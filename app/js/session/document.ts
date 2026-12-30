/**
 * The shared document as files (the session protocol, section 5).
 *
 * Everything in it may come from a stranger. Paths are checked before they are
 * named to the caller, and names are cleaned. What a joiner may not do in
 * version 1 is not offered: delete, rename, write the holder's keys.
 */
import * as Y from "yjs";
import { SessionError } from "./errors.ts";
import type { Emitter } from "./events.ts";
import { readFeatures, type Feature } from "./features.ts";
import type { LocalParticipant, Permission } from "./participants.ts";
import type { FilesChange, SessionEvents, SessionInfo } from "./session_events.ts";
import { hasOneLineBreak, lineBreak, textEdits, wellFormed, withLineBreaks } from "./text_change.ts";
import { byteLength, clashingPaths, foldPath, label, newPathProblem, pathProblem } from "./untrusted.ts";

/** A holder without `save-over-1mb` saves no file over this. */
export const MAX_FILE_BYTES = 1_000_000;
/** The same with `save-over-1mb` */
export const MAX_SAVED_BYTES = 50_000_000;
/**
 * Without `split-sync`, everything together has to fit into one message of 16 MiB,
 * or no new device can join. The rest is left for what Yjs adds.
 */
export const MAX_SESSION_BYTES = 15_000_000;

export interface SharedFile {
    path: string;
    /** In UTF-8 */
    bytes: number;
    /** The holder no longer saves this file */
    tooLarge: boolean;
    /** Another file differs only in case or Unicode form; on many disks they are one */
    clash: boolean;
}

/** An entry that is not used. The name is cleaned and cut: for showing only. */
export interface RefusedEntry {
    name: string;
    problem: string;
}

/**
 * The origin of every change made on this side, as Yjs passes it on. An editor
 * that changes a Y.Text itself uses `SharedDocument.origin` too: undo can then
 * be limited to one's own changes, and a change can be told to be local.
 * A later version can put here what a change came from, such as a proposal.
 */
export class LocalOrigin {
    constructor(readonly participant: LocalParticipant) {}
}

export interface DocumentOptions {
    doc: Y.Doc;
    events: Emitter<SessionEvents>;
    participant: LocalParticipant;
    /** Whether another device has answered on this connection */
    isSynced: () => boolean;
    /** Whether a first answer is still awaited: then what has come may not be all */
    isCatchingUp?: () => boolean;
    /** These hold whatever the holder announces */
    maxFileBytes?: number;
    maxSessionBytes?: number;
}

export class SharedDocument {
    readonly origin: LocalOrigin;
    /** What the holder says it can do: hints, not promises */
    features: ReadonlySet<Feature> = new Set();
    private readonly entries: Y.Map<unknown>;
    private readonly modes: Y.Map<unknown>;
    private readonly meta: Y.Map<unknown>;
    /** Sizes that are known; a change of the text removes its size */
    private readonly sizes = new WeakMap<Y.Text, number>();
    private readonly over = new Set<string>();
    private sessionOver = false;
    private ended = false;

    constructor(private readonly options: DocumentOptions) {
        this.origin = new LocalOrigin(options.participant);
        this.entries = options.doc.getMap("files");
        this.modes = options.doc.getMap("modes");
        this.meta = options.doc.getMap("meta");
        this.entries.observeDeep(this.onFiles);
        this.meta.observe(this.onMeta);
        this.checkSizes([...this.entries.keys()]);
    }

    get maxFileBytes(): number {
        return this.options.maxFileBytes ?? (this.features.has("save-over-1mb") ? MAX_SAVED_BYTES : MAX_FILE_BYTES);
    }

    get maxSessionBytes(): number {
        return this.options.maxSessionBytes ?? (this.features.has("split-sync") ? Infinity : MAX_SESSION_BYTES);
    }

    // ---- reading -----------------------------------------------------------------

    /** The files that can be used, sorted by path. Files over the limit are in it. */
    files(): SharedFile[] {
        const clashing = clashingPaths(this.paths());
        return this.paths().sort((a, b) => a < b ? -1 : 1).map((path) => {
            const bytes = this.bytes(this.entries.get(path) as Y.Text);
            return { path, bytes, tooLarge: bytes > this.maxFileBytes, clash: clashing.has(path) };
        });
    }

    /** Entries that are left out, so that they can be mentioned. */
    refused(): RefusedEntry[] {
        return [...this.entries.keys()].flatMap((path) => {
            const problem = entryProblem(path, this.entries.get(path));
            return problem ? [{ name: label(path) || "(no name)", problem }] : [];
        });
    }

    has(path: string): boolean {
        return !entryProblem(path, this.entries.get(path));
    }

    read(path: string): string {
        return this.text(path).toString();
    }

    /**
     * The shared text itself, for an editor that is bound to it. It ends with a
     * `files` event that names the path in `removed` or `replaced`; writing to it
     * afterwards reaches nobody. Insert strings only, with the line break that the
     * file has, whole characters, and with `origin`.
     */
    text(path: string): Y.Text {
        this.alive();
        const value = this.entries.get(path);
        if (value === undefined) {
            throw new SessionError("no-such-file", "The session has no such file", label(path));
        }
        const problem = entryProblem(path, value);
        if (problem) {
            throw new SessionError(pathProblem(path) ? "bad-path" : "not-plain-text", `This entry ${problem}`, label(path));
        }
        return value as Y.Text;
    }

    /** The ACE mode that somebody chose by hand, such as `ace/mode/php`, or null. */
    mode(path: string): string | null {
        const mode = this.modes.get(path);
        // Used to load a script, so nothing but the known form
        return typeof mode === "string" && /^ace\/mode\/[a-z0-9_]{1,40}$/.test(mode) ? mode : null;
    }

    info(): SessionInfo {
        const folder = label(this.meta.get("folder"));
        const active = this.meta.get("active");
        return {
            folder: folder || null,
            device: label(this.meta.get("device")),
            active: pathProblem(active) ? null : active as string
        };
    }

    // ---- writing --------------------------------------------------------------------

    /**
     * Makes the text of a file equal to `text` with as small a change as can be
     * found, so that what others type meanwhile is kept. Returns what the file
     * has now, which can differ from `text`: line breaks become those that the
     * file has, a byte order mark goes, and halves of characters are replaced.
     *
     * Give in `expected` the text that the new one was made from. If somebody
     * else changed the file since, writing would undo that: the error `changed`
     * says so, and the caller merges and tries again.
     */
    write(path: string, text: string, { expected }: { expected?: string } = {}): string {
        this.may("edit");
        const shared = this.text(path);
        const before = shared.toString();
        if (before.length !== shared.length) {
            // An embedded object counts as a character but is not in the text
            throw new SessionError("not-plain-text", "This entry has more than text in it", path);
        }
        if (expected !== undefined && expected !== before) {
            throw new SessionError("changed", "The file was changed by somebody else", path);
        }
        const wanted = lineBreak(before);
        let after = wellFormed(before.startsWith("\ufeff") ? text : withoutMark(text));
        if (wanted && hasOneLineBreak(before)) {
            after = withLineBreaks(after, wanted);
        }
        const edits = textEdits(before, after);
        if (wanted) {
            for (const edit of edits) {
                edit.insert = withLineBreaks(edit.insert, wanted);
            }
        }
        const growth = edits.reduce((sum, { at, remove, insert }) => sum + byteLength(insert) - byteLength(before.slice(at, at + remove)), 0);
        this.checkRoom(path, this.bytes(shared), growth);
        this.options.doc.transact(() => {
            // From the end, so that the positions before stay right
            for (const { at, remove, insert } of edits.reverse()) {
                if (remove) {
                    shared.delete(at, remove);
                }
                if (insert) {
                    shared.insert(at, insert);
                }
            }
        }, this.origin);
        return shared.toString();
    }

    /**
     * Adds a file. The holder then writes it to the disk; if the disk has that
     * file already, although nobody opened it, the disk wins, and the text given
     * here is kept under another name (5.3). Nothing tells which happened.
     *
     * Two devices that create the same path without knowing of each other lose
     * one of the two texts. So this waits for `synced`, unless `offline` is true.
     */
    create(path: string, text = "", { offline = false }: { offline?: boolean } = {}): void {
        this.may("edit");
        this.alive();
        const problem = newPathProblem(path);
        if (problem) {
            throw new SessionError("bad-path", `The path ${problem}`, label(path));
        }
        const fold = foldPath(path);
        for (const other of this.entries.keys()) {
            const otherFold = foldPath(other);
            if (otherFold === fold || otherFold.startsWith(fold + "/") || fold.startsWith(otherFold + "/")) {
                throw new SessionError("file-exists", "There is a file or folder with that name", path);
            }
        }
        if (!offline && !this.options.isSynced()) {
            throw new SessionError("not-synced", "Other devices may have a file with that name", path);
        }
        const content = wellFormed(withoutMark(text));
        this.checkRoom(path, 0, byteLength(content));
        this.options.doc.transact(() => {
            this.entries.set(path, new Y.Text(content));
        }, this.origin);
    }

    /**
     * Asks the holder to share all text files of the folder. It never answers:
     * the list grows for a while, and may stop at a limit without a word (11, 8).
     */
    requestAllFiles(): void {
        this.alive();
        this.setMeta("pullAll");
    }

    /** Whether this device or another has asked. It cannot be taken back */
    get allFilesRequested(): boolean {
        return this.meta.get("pullAll") === true;
    }

    /** Tells the holder that somebody joined; it offers to end the session only then. */
    announce(): void {
        if (!this.ended) {
            this.setMeta("phoneSeen");
        }
    }

    /** Nothing can be read or written from now on. */
    end() {
        this.ended = true;
        this.entries.unobserveDeep(this.onFiles);
        this.meta.unobserve(this.onMeta);
    }

    // ---- inside -----------------------------------------------------------------------

    /** The two keys of `meta` that a joiner may write; both are only ever set to true. */
    private setMeta(key: "pullAll" | "phoneSeen") {
        if (this.meta.get(key) !== true) {
            this.options.doc.transact(() => this.meta.set(key, true), this.origin);
        }
    }

    private alive() {
        if (this.ended) {
            throw new SessionError("ended", "The session has ended");
        }
    }

    /** Only this side keeps to it: version 1 has nothing that would stop others */
    private may(permission: Permission) {
        if (!this.options.participant.permissions.includes(permission)) {
            throw new SessionError("not-permitted", `This participant may not ${permission}`);
        }
    }

    private paths(): string[] {
        return [...this.entries.keys()].filter((path) => this.has(path));
    }

    private bytes(text: Y.Text): number {
        let size = this.sizes.get(text);
        if (size === undefined) {
            this.sizes.set(text, size = byteLength(text.toString()));
        }
        return size;
    }

    /** At least as many bytes as the session has; exact only near a limit */
    private total(limit: number): number {
        const texts = [...this.entries.values()].filter((value) => value instanceof Y.Text);
        const most = texts.reduce((sum, text) => sum + 3 * text.length, 0);
        return most <= limit ? most : texts.reduce((sum, text) => sum + this.bytes(text), 0);
    }

    /** What makes a file smaller is always allowed */
    private checkRoom(path: string, now: number, growth: number) {
        if (growth <= 0) {
            return;
        }
        if (now + growth > this.maxFileBytes) {
            throw new SessionError("file-too-large", `Files over ${this.maxFileBytes} bytes are not saved by the other device`, path);
        }
        if (this.total(this.maxSessionBytes - growth) + growth > this.maxSessionBytes) {
            throw new SessionError("session-too-large", "The session has no room for more: no other device could join any more", path);
        }
    }

    private readonly onFiles = (events: Y.YEvent<any>[], transaction: Y.Transaction) => {
        const change: FilesChange = {
            added: [], removed: [], replaced: [], changed: [], renamed: null,
            // Undo is one's own doing too, although Yjs names its manager
            local: transaction.origin === this.origin || transaction.origin instanceof Y.UndoManager,
            clients: [...transaction.afterState].filter(([client, clock]) => clock > (transaction.beforeState.get(client) ?? 0)).map(([client]) => client)
        };
        for (const event of events) {
            if (event.target === this.entries) {
                event.changes.keys.forEach(({ action }, path) => {
                    if (pathProblem(path)) {
                        return;
                    }
                    if (action === "delete" || !this.has(path)) {
                        change.removed.push(path);
                    } else {
                        change[action === "add" ? "added" : "replaced"].push(path);
                    }
                });
            } else {
                const path = event.path[0];
                const text = typeof path === "string" ? this.entries.get(path) : null;
                if (text instanceof Y.Text) {
                    this.sizes.delete(text);
                    if (this.has(path as string)) {
                        change.changed.push(path as string);
                    }
                }
            }
        }
        // It stays in the document for ever, so it counts only when it comes
        // together with what it describes
        if (change.removed.length && transaction.changed.get(this.meta as Y.AbstractType<any>)?.has("lastRename")) {
            const { from, to } = (this.meta.get("lastRename") ?? {}) as { from?: string; to?: string };
            if (change.removed.includes(from!) && this.has(to!)) {
                change.renamed = { from: from!, to: to! };
            }
        }
        if (change.added.length || change.removed.length || change.replaced.length || change.changed.length) {
            this.options.events.emit("files", change);
            // A large session comes in parts, and what the holder can do may be in the last
            if (change.local || !this.options.isCatchingUp?.()) {
                this.checkSizes([...change.added, ...change.removed, ...change.replaced, ...change.changed]);
            }
        }
    };

    /** When the first answer has come: what was put off until all is there */
    caughtUp() {
        this.checkSizes([...this.entries.keys()]);
    }

    private readonly onMeta = (event: Y.YMapEvent<unknown>) => {
        if (event.keysChanged.has("features") || event.keysChanged.has("protocol")) {
            const features = readFeatures(this.meta.get("protocol"), this.meta.get("features"));
            if (features.size !== this.features.size || [...features].some((name) => !this.features.has(name))) {
                this.features = features;
                this.options.events.emit("features", features);
                this.caughtUp();
            }
        }
        if (["folder", "device", "active"].some((key) => event.keysChanged.has(key))) {
            this.options.events.emit("info", this.info());
        }
    };

    /** Says once when a limit is passed, whoever did it */
    private checkSizes(paths: string[]) {
        for (const path of paths) {
            const text = this.has(path) ? this.entries.get(path) as Y.Text : null;
            if (!text || 3 * text.length <= this.maxFileBytes || this.bytes(text) <= this.maxFileBytes) {
                this.over.delete(path);
            } else if (!this.over.has(path)) {
                this.over.add(path);
                this.options.events.emit("error", new SessionError("file-too-large",
                    `The file is over ${this.maxFileBytes} bytes. The other device no longer saves it`, path));
            }
        }
        const over = this.total(this.maxSessionBytes) > this.maxSessionBytes;
        if (over && !this.sessionOver) {
            this.options.events.emit("error", new SessionError("session-too-large",
                "The session is so large that no other device may be able to join"));
        }
        this.sessionOver = over;
    }
}

function withoutMark(text: string): string {
    return text.startsWith("\ufeff") ? text.slice(1) : text;
}

function entryProblem(path: unknown, value: unknown): string | null {
    const problem = pathProblem(path);
    if (problem) {
        return `has a path that ${problem}`;
    }
    return value instanceof Y.Text && !(value instanceof Y.XmlText) ? null : "is not a text";
}
