/**
 * The files of a held session and the folder, kept equal. The rules, in the order
 * of their weight:
 *
 * - A file is written only over a text that this holder has read, and only while
 *   the disk still has that text (`HostFolder.write`).
 * - A text is given up only if it is somewhere else: when both sides changed the
 *   same place, the one from the disk is first kept as `name.bak`, as the editor does.
 * - A path is used only after `usable` has said yes, whoever named it.
 * - Everything that is not on the disk is in `unsaved`, with the reason.
 *
 * All work on files goes through one queue, so nothing here meets itself.
 */
import * as Y from "yjs";
import { MAX_FILE_BYTES, MAX_SAVED_BYTES } from "./document.ts";
import type { Environment, Timer } from "./environment.ts";
import type { OpenRefusal } from "./folder.ts";
import { failedWith, type FoundFile, type HostFolder } from "./host_folder.ts";
import { textEdits, wellFormed } from "./text_change.ts";
import { byteLength, foldPath, label, newPathProblem, pathProblem } from "./untrusted.ts";

const SAVE_AFTER = 400;
/** While somebody types without a pause */
const SAVE_WITHIN = 5_000;
/** An edit that is still not on the disk after this is reported */
const PENDING_AFTER = 1_000;
const LOOK_EVERY = 3_000;
/** A file that looks changed is read only when it looks the same twice, this far apart */
const SETTLE = 500;
const LOOK_AT_MOST = 200;
const RETRY_FIRST = 5_000;
const RETRY_LONGEST = 60_000;
/** A list that is not older than this is not made again to look for one name */
const LIST_LASTS = 2_000;
/** Tries to write a file that others change at the same moment, before a pause */
const TRIES = 4;

/** Files in a session. More are taken out again */
export const MAX_SHARED = 5_000;
/** New files on the disk while a session is held without a break: a limit for what others can do to it */
export const MAX_CREATED = 1_000;
/** All files that others ask for in that time, in bytes */
export const MAX_REQUESTED = 50_000_000;
/** With one `pullAll` */
export const MAX_PULLED = 2_000;

export type FailureCode = "no-permission" | "missing" | "too-large" | "not-text" | "error";

export interface Unsaved {
    code: FailureCode;
    /** For the user, and for the others. Without anything about this computer */
    message: string;
}

/** What the user of the holder should hear of */
export type HostNotice =
    /** Changed at the same place on the disk and in the session: `copy` has the text from the disk */
    | { kind: "conflict"; path: string; copy: string }
    /** Somebody made a file whose name was taken: their text is in `copy` */
    | { kind: "name-taken"; path: string; copy: string }
    /** Somebody made an entry that must not be. It was taken out. `path` is for showing only */
    | { kind: "refused"; path: string; reason: string }
    /** `pullAll` stopped at a limit, or a limit on what others can do was reached */
    | { kind: "limit"; reason: string };

export interface HostedFilesOptions {
    env: Environment;
    doc: Y.Doc;
    folder: HostFolder;
    /** Texts of the disk, as this holder last knew them */
    bases: Map<string, string>;
    keepBase: (path: string, text: string | null) => void;
    /** What happened to a file: shown to the others */
    saved: (path: string, text: string) => void;
    pending: (path: string) => void;
    failed: (path: string, problem: Unsaved) => void;
    /** An entry left the session */
    dropped: (path: string) => void;
    /** The folder may not be shared any more. It was not touched */
    refused: () => void;
    /** Whether the folder can be used */
    access: (allowed: boolean) => void;
    /** Names of files have come or gone */
    listed: () => void;
    unsavedChanged: () => void;
    notice: (notice: HostNotice) => void;
}

/** Origin of what comes from the disk, and of all else that this module changes */
export const DISK = Symbol("disk");

const PROBLEMS: Record<FailureCode, string> = {
    "no-permission": "The computer with the files may not write to the folder now.",
    "missing": "The file is no longer on the disk. It is not made again.",
    "too-large": "The file is too large to be saved.",
    "not-text": "This is not a text file on the disk.",
    "error": "The file could not be written."
};

/** An entry of a kept session that is closed now */
export interface TakenOut {
    path: string;
    /** Its text, if that had not reached the disk */
    unwritten: string | null;
    /** The text of the disk, as it was last known */
    base: string;
}

export class HostedFiles {
    /** What `start` took out, as this holder had shared it before and may not now */
    readonly takenOut: TakenOut[] = [];
    /** Shared files whose text is not on the disk, although it was tried */
    readonly unsaved = new Map<string, Unsaved>();
    private readonly entries: Y.Map<unknown>;
    /** Changed, and since when */
    private readonly dirty = new Map<string, number>();
    /** Edited, and not known to be on the disk */
    private readonly awaiting = new Map<string, number>();
    /** How a file looked when it was last read. Nothing after a write: it is then read once more */
    private readonly seen = new Map<string, string>();
    private readonly changing = new Map<string, string>();
    private readonly retries = new Map<string, { at: number; wait: number }>();
    /** `folds`: files and folders under the name that a disk without capital letters has for them */
    private known: { files: Set<string>; folds: Map<string, string>; at: number } | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private active = false;
    private saving: Timer = null;
    private reporting: Timer = null;
    private looking: Timer = null;
    private lookFrom = 0;
    private lapsed: "read" | "write" | null = null;
    private created = 0;
    private requested = 0;
    private pulling = false;

    constructor(private readonly options: HostedFilesOptions) {
        this.entries = options.doc.getMap("files");
    }

    /** Looks at every shared file: either side may have changed since the last time */
    start() {
        this.active = true;
        this.takeOut();
        this.examine([...this.entries.keys()]);
        this.entries.observeDeep(this.onChange);
        for (const path of this.options.bases.keys()) {
            if (!this.entries.has(path)) {
                this.forgetBase(path);
            }
        }
        for (const path of this.entries.keys()) {
            this.touch(path);
        }
        this.saveSoon(0);
        this.lookSoon();
    }

    /** From now on nothing is read or written. What the disk is doing already cannot be called back */
    halt() {
        if (!this.active) {
            return;
        }
        this.active = false;
        this.entries.unobserveDeep(this.onChange);
        for (const timer of [this.saving, this.reporting, this.looking]) {
            this.options.env.clearTimeout(timer);
        }
    }

    /** Settles when nothing is being read or written any more */
    async idle(): Promise<void> {
        let last;
        do {
            last = this.queue;
            await last;
        } while (last !== this.queue);
    }

    /** Writes everything that is not on the disk, what failed before included */
    async flush(): Promise<void> {
        for (const path of this.unsaved.keys()) {
            this.touch(path);
        }
        // A merge or a taken name can make another file to write
        for (let i = 0; i < TRIES && this.dirty.size && this.active; i++) {
            this.saveNow();
            await this.idle();
        }
    }

    /** Whether everything of the session is on the disk */
    get saved(): boolean {
        return !this.dirty.size && !this.awaiting.size && !this.unsaved.size;
    }

    // ---- which paths --------------------------------------------------------------------

    /** Why nobody may use a path, or null. Every way to the folder goes through this */
    private problem(path: string): string | null {
        const problem = pathProblem(path);
        return problem ? `The path ${problem}` : this.options.folder.closed(path);
    }

    /** The last check, just before the folder is asked for anything */
    private usable(path: string): string {
        if (!this.active) {
            throw new Error("The session is no longer held here");
        }
        if (this.problem(path)) {
            throw new Error("This path is closed");
        }
        return path;
    }

    /** The text under a path, or null if there is none or it is not only text */
    private text(path: string): Y.Text | null {
        const value = this.entries.get(path);
        return value instanceof Y.Text && !(value instanceof Y.XmlText) ? value : null;
    }

    /**
     * Files of a kept session that are closed now, as the user has changed what is hidden.
     * Nobody did anything wrong. The text stays on the disk and leaves the session.
     */
    private takeOut() {
        for (const [path, base] of this.options.bases) {
            if (this.entries.has(path) && this.problem(path)) {
                const text = this.text(path)?.toString();
                this.takenOut.push({ path, base, unwritten: text !== undefined && wellFormed(text) !== base ? text : null });
            }
        }
        if (this.takenOut.length) {
            const modes = this.options.doc.getMap("modes");
            this.change(() => this.takenOut.forEach(({ path }) => {
                this.entries.delete(path);
                modes.delete(path);
            }));
        }
    }

    /**
     * Takes out entries that must not be there. Their text is not kept: no device
     * that follows the protocol makes such an entry, and its user is told.
     */
    private examine(paths: string[]) {
        const refused: [string, string][] = [];
        let room = MAX_SHARED - (this.entries.size - paths.length);
        for (const path of paths) {
            const reason = this.problem(path) ??
                (!this.text(path) ? "It is not a text" :
                    room-- <= 0 && !this.options.bases.has(path) ? "The session has too many files" : null);
            if (reason && this.entries.has(path)) {
                refused.push([path, reason]);
            }
        }
        if (refused.length) {
            this.change(() => refused.forEach(([path]) => this.entries.delete(path)));
            for (const [path, reason] of refused.slice(0, 20)) {
                this.options.notice({ kind: "refused", path: label(path), reason });
            }
            if (refused.length > 20) {
                this.options.notice({ kind: "limit", reason: `${refused.length} entries that must not be there were taken out` });
            }
        }
    }

    private change(work: () => void) {
        this.options.doc.transact(work, DISK);
    }

    // ---- changes in the session ------------------------------------------------------------

    private readonly onChange = (events: Y.YEvent<any>[], transaction: Y.Transaction) => {
        const ours = transaction.origin === DISK;
        const fresh: string[] = [];
        for (const event of events) {
            if (event.target === this.entries) {
                for (const [path, { action }] of event.changes.keys) {
                    if (action !== "add") {
                        // Whatever is there now was not made from the text on the disk
                        this.forgetBase(path);
                    }
                    if (action === "delete") {
                        this.drop(path);
                    } else if (!ours) {
                        fresh.push(path);
                        this.edited(path);
                    }
                }
            } else if (typeof event.path[0] === "string" && !ours) {
                this.edited(event.path[0]);
            }
        }
        if (fresh.length) {
            // Not inside the change that brought them
            queueMicrotask(() => {
                if (this.active) {
                    this.examine(fresh);
                }
            });
        }
        this.saveSoon();
    };

    private drop(path: string) {
        for (const map of [this.dirty, this.awaiting, this.seen, this.changing, this.retries]) {
            map.delete(path);
        }
        this.options.dropped(path);
        if (this.unsaved.delete(path)) {
            this.options.unsavedChanged();
        }
    }

    private touch(path: string) {
        if (!this.dirty.has(path)) {
            this.dirty.set(path, this.options.env.now());
        }
    }

    private edited(path: string) {
        const { env } = this.options;
        this.touch(path);
        if (!this.awaiting.has(path)) {
            this.awaiting.set(path, env.now());
        }
        this.reporting ??= env.setTimeout(this.report, PENDING_AFTER);
    }

    /** Most edits are on the disk before this, and get one receipt instead of two */
    private readonly report = () => {
        const { env } = this.options;
        this.reporting = null;
        for (const [path, since] of this.awaiting) {
            if (env.now() - since < PENDING_AFTER) {
                this.reporting ??= env.setTimeout(this.report, PENDING_AFTER);
            } else if (!this.unsaved.has(path)) {
                this.options.pending(path);
            }
        }
    };

    private saveSoon(after = SAVE_AFTER) {
        const { env } = this.options;
        if (!this.active || !this.dirty.size) {
            return;
        }
        env.clearTimeout(this.saving);
        const [oldest] = this.dirty.values();
        this.saving = env.setTimeout(() => this.saveNow(), Math.max(0, Math.min(after, oldest! + SAVE_WITHIN - env.now())));
    }

    private saveNow() {
        this.options.env.clearTimeout(this.saving);
        const paths = [...this.dirty.keys()];
        this.dirty.clear();
        for (const path of paths) {
            void this.inTurn(() => this.save(path));
        }
    }

    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const done = this.queue.then(work);
        this.queue = done.catch(() => {});
        return done;
    }

    // ---- the bases ------------------------------------------------------------------------------

    private setBase(path: string, text: string) {
        if (this.options.bases.get(path) !== text) {
            this.options.bases.set(path, text);
            this.options.keepBase(path, text);
        }
    }

    private forgetBase(path: string) {
        if (this.options.bases.delete(path)) {
            this.options.keepBase(path, null);
        }
    }

    // ---- one file ---------------------------------------------------------------------------------

    private async save(path: string): Promise<void> {
        if (!this.active || !this.entries.has(path)) {
            return;
        }
        try {
            const problem = await this.reconcile(path);
            if (problem) {
                this.fail(path, problem, PROBLEMS[problem]);
            }
        } catch (error) {
            if (this.active) {
                this.caught(path, error);
            }
        }
    }

    private caught(path: string, error: unknown) {
        const lapsed = failedWith(error, "permission");
        if (!lapsed) {
            // The name of the error only: a message can hold more than the console should
            console.warn("A file of a held session could not be saved:", (error as Error | null)?.name);
        }
        this.fail(path, lapsed ? "no-permission" : "error", PROBLEMS[lapsed ? "no-permission" : "error"]);
        const wait = Math.min(RETRY_LONGEST, 2 * (this.retries.get(path)?.wait ?? RETRY_FIRST / 2));
        this.retries.set(path, { at: this.options.env.now() + wait, wait });
    }

    private fail(path: string, code: FailureCode, message: string) {
        if (this.entries.has(path)) {
            this.awaiting.delete(path);
            this.unsaved.set(path, { code, message });
            this.options.failed(path, { code, message });
            this.options.unsavedChanged();
        }
    }

    private succeeded(path: string, text: string) {
        this.retries.delete(path);
        const now = this.text(path)?.toString();
        if (now === text) {
            this.awaiting.delete(path);
        }
        if (this.unsaved.delete(path)) {
            this.options.unsavedChanged();
        }
        this.options.saved(path, text);
    }

    private async read(path: string, most: number): Promise<FoundFile> {
        const found = await this.asked("read", () => this.options.folder.read(this.usable(path), most));
        this.seen.set(path, found.state === "missing" ? GONE : found.version);
        return found;
    }

    private async write(path: string, text: string, expected: string | undefined): Promise<void> {
        await this.asked("write", () => this.options.folder.write(this.usable(path), text, expected));
        // Not what it looks like now: that could be the work of another program already
        this.seen.delete(path);
        this.changing.delete(path);
    }

    /** Ends the holding if the folder may not be shared any more. Throws then */
    private async allowed(): Promise<void> {
        if (await this.options.folder.refusal()) {
            if (this.active) {
                this.options.refused();
            }
            throw new Error("The folder may not be shared");
        }
    }

    /** Notices when access to the folder goes and comes back. That it can be read does not say that it can be written */
    private async asked<T>(what: "read" | "write", work: () => Promise<T>): Promise<T> {
        try {
            await this.allowed();
            const result = await work();
            if (this.lapsed === what || what === "write" && this.lapsed) {
                this.lapsed = null;
                this.options.access(true);
            }
            return result;
        } catch (error) {
            if (failedWith(error, "permission") && this.lapsed !== what) {
                this.lapsed = what;
                this.options.access(false);
            }
            throw error;
        }
    }

    /**
     * Makes the disk and the session agree about one file, or says why not. After
     * every wait all is looked up again, since others go on typing.
     */
    private async reconcile(path: string): Promise<FailureCode | null> {
        const { bases, folder } = this.options;
        for (let tries = 0; tries < TRIES; tries++) {
            const before = bases.get(path);
            // A file that was never read is not opened here at any size
            const found = await this.read(path, before === undefined ? MAX_FILE_BYTES : MAX_SAVED_BYTES);
            const shared = this.text(path);
            if (!this.active || !this.entries.has(path)) {
                return null;
            }
            if (!shared) {
                return "not-text";
            }
            if (found.state !== "text" || !found.text.startsWith("\ufeff")) {
                this.cleaned(shared);
            }
            const mine = shared.toString();
            if (mine.length !== shared.length) {
                // Something else than text is in it, which a file cannot hold
                return "not-text";
            }
            const base = bases.get(path);
            if (base !== before) {
                continue;
            }
            if (found.state === "too-large" || found.state === "not-text") {
                return found.state;
            }
            if (found.state === "missing") {
                if (base !== undefined) {
                    // Another program removed it. Nothing is lost by not making it again: the text is here
                    return "missing";
                }
                if (!await this.create(path)) {
                    continue;
                }
                return null;
            }
            if (base === undefined && mine !== found.text) {
                await this.neverRead(path, shared, found.text);
                continue;
            }
            if (base !== undefined && base !== found.text && mine !== found.text) {
                const merged = mine === base ? found.text : folder.merge(base, mine, found.text);
                if (merged === null) {
                    const copy = await this.keepCopy(path, found.text);
                    // Now it is known, and it is safe. If the disk has changed again, the next round sees it
                    this.setBase(path, found.text);
                    this.options.notice({ kind: "conflict", path, copy });
                    continue;
                }
                this.replace(shared, mine, merged);
            }
            // From here on the disk's text is known, and all of it is in the session
            this.setBase(path, found.text);
            const text = wellFormed(shared.toString());
            if (text !== found.text) {
                const problem = unfit(text);
                if (problem) {
                    return problem;
                }
                try {
                    await this.write(path, text, found.text);
                } catch (error) {
                    if (failedWith(error, "conflict")) {
                        continue;
                    }
                    throw error;
                }
                if (!this.settled(path, shared, text)) {
                    return null;
                }
            }
            this.succeeded(path, text);
            return null;
        }
        throw new Error("The file keeps changing");
    }

    /** After a write. False if the entry was replaced meanwhile: what is there now was not made from this text */
    private settled(path: string, shared: Y.Text, text: string): boolean {
        if (this.entries.get(path) !== shared) {
            return false;
        }
        this.setBase(path, text);
        return true;
    }

    /** A byte order mark belongs to the file, not to the text */
    private cleaned(shared: Y.Text) {
        const marks = /^\ufeff+/.exec(shared.toString())?.[0].length;
        if (marks) {
            this.change(() => shared.delete(0, marks));
        }
    }

    private replace(shared: Y.Text, before: string, after: string) {
        this.change(() => {
            for (const { at, remove, insert } of textEdits(before, after).reverse()) {
                if (remove) {
                    shared.delete(at, remove);
                }
                if (insert) {
                    shared.insert(at, insert);
                }
            }
        });
    }

    /** A new file. False if it has to be looked at again */
    private async create(path: string): Promise<boolean> {
        if (newPathProblem(path)) {
            this.fail(path, "error", "A file with this name cannot be made on every computer.");
            return true;
        }
        if (this.created >= MAX_CREATED) {
            this.fail(path, "error", "Too many new files were made in this session.");
            return true;
        }
        const { folds } = await this.list(LIST_LASTS);
        const fold = foldPath(path);
        const folder = ancestors(path).find((directory) => (folds.get(foldPath(directory)) ?? directory) !== directory);
        if (folder !== undefined) {
            this.fail(path, "error", "There is a folder whose name differs only in capital letters or accents.");
            return true;
        }
        const other = folds.get(fold) ?? [...this.options.bases.keys()].find((known) => known !== path && foldPath(known) === fold);
        const shared = this.text(path);
        if (!shared) {
            return false;
        }
        if (other !== undefined && other !== path) {
            // Many disks take the two names for one file
            await this.moveAside(path);
            return true;
        }
        const text = wellFormed(shared.toString());
        const problem = unfit(text);
        if (problem) {
            this.fail(path, problem, PROBLEMS[problem]);
            return true;
        }
        try {
            await this.write(path, text, undefined);
        } catch (error) {
            if (failedWith(error, "conflict")) {
                return false;
            }
            throw error;
        }
        this.created++;
        this.known?.files.add(path);
        for (const name of [...ancestors(path), path]) {
            this.known?.folds.set(foldPath(name), name);
        }
        this.options.listed();
        if (this.settled(path, shared, text)) {
            this.succeeded(path, text);
        }
        return true;
    }

    /**
     * The disk has a file that this holder never read. The file wins the name, and
     * what was typed gets another.
     */
    private async neverRead(path: string, shared: Y.Text, disk: string) {
        const copy = shared.length ? await this.freeName(path) : null;
        if (this.entries.get(path) !== shared || !this.active) {
            return;
        }
        const mine = shared.toString();
        if (mine && !copy) {
            return;
        }
        this.setBase(path, disk);
        this.change(() => {
            if (mine) {
                this.entries.set(copy!, new Y.Text(mine));
            }
            this.replace(shared, mine, disk);
        });
        if (mine) {
            this.edited(copy!);
            this.saveSoon();
            this.options.notice({ kind: "name-taken", path, copy: copy! });
        }
    }

    /** For a name that differs only in case or Unicode form from one that is taken */
    private async moveAside(path: string) {
        const copy = await this.freeName(path);
        const mine = this.text(path)?.toString();
        this.change(() => {
            if (mine) {
                this.entries.set(copy, new Y.Text(mine));
            }
            this.entries.delete(path);
        });
        if (mine) {
            this.edited(copy);
            this.saveSoon();
        }
        this.options.notice(mine ? { kind: "name-taken", path, copy } :
            { kind: "refused", path, reason: "There is a file whose name differs only in capital letters or accents" });
    }

    /** `dir/name (guest).ext`, with a number if that is taken */
    private async freeName(path: string): Promise<string> {
        if (this.entries.size >= MAX_SHARED) {
            throw new Error("The session has too many files");
        }
        const { folds } = await this.list(LIST_LASTS);
        const taken = new Set([...folds.keys(), ...[...this.entries.keys()].map(foldPath)]);
        const slash = path.lastIndexOf("/") + 1;
        const dot = path.lastIndexOf(".");
        const cut = dot > slash ? dot : path.length;
        for (let number = 1; number <= MAX_SHARED; number++) {
            const name = `${path.slice(0, cut)} (guest${number === 1 ? "" : " " + number})${path.slice(cut)}`;
            if (!this.problem(name) && !taken.has(foldPath(name)) && await this.asked("read", () => this.options.folder.version(this.usable(name))) === null) {
                return name;
            }
        }
        throw new Error("No free name was found");
    }

    /** The text from the disk as `path.bak`, `path.bak2`, ...: the first that is free, or has it already */
    private async keepCopy(path: string, text: string): Promise<string> {
        for (let number = 1; number <= 1_000; number++) {
            const copy = `${path}.bak${number === 1 ? "" : number}`;
            if (this.problem(copy) || this.entries.has(copy)) {
                continue;
            }
            try {
                await this.asked("write", () => this.options.folder.write(this.usable(copy), text, undefined));
                this.known?.files.add(copy);
                this.options.listed();
                return copy;
            } catch (error) {
                if (!failedWith(error, "conflict")) {
                    throw error;
                }
            }
        }
        throw new Error("No free name was found for the copy");
    }

    /** The user wants a file back that another program removed */
    restore(path: string) {
        if (this.unsaved.get(path)?.code === "missing") {
            this.forgetBase(path);
            this.edited(path);
            this.saveSoon(0);
        }
    }

    // ---- opening ---------------------------------------------------------------------------------------

    /**
     * Shares a file. It must be there under exactly this name, and be text. Only
     * reads. `asked`: for somebody else, within the limits for them.
     */
    open(path: string, asked: boolean): Promise<OpenRefusal | null> {
        if (pathProblem(path)) {
            return Promise.resolve("bad-path");
        }
        if (this.problem(path)) {
            return Promise.resolve("skipped");
        }
        return this.inTurn(async () => {
            if (!this.active) {
                return "failed";
            }
            if (this.text(path)) {
                return null;
            }
            try {
                // On many disks another spelling opens the file, too, which would then be shared twice
                if (!this.known?.files.has(path) && !(await this.list(asked ? LIST_LASTS : 0)).files.has(path)) {
                    return "not-found";
                }
                if (looksBinary(path)) {
                    return "not-text";
                }
                const found = await this.read(path, MAX_FILE_BYTES);
                if (found.state !== "text") {
                    return found.state === "missing" ? "not-found" : found.state;
                }
                if (!this.active || this.entries.has(path)) {
                    return this.entries.has(path) ? null : "failed";
                }
                if (this.entries.size >= MAX_SHARED || asked && this.requested + found.bytes > MAX_REQUESTED) {
                    return "limit";
                }
                if (asked) {
                    this.requested += found.bytes;
                }
                this.setBase(path, found.text);
                this.change(() => this.entries.set(path, new Y.Text(found.text)));
                this.succeeded(path, found.text);
                return null;
            } catch (error) {
                return failedWith(error, "permission") ? "no-permission" : "failed";
            }
        });
    }

    /**
     * For an editor that is about to show the shared text: what the disk has now is
     * in it when this resolves, also if another program or that editor itself has
     * just written the file.
     */
    async openCurrent(path: string): Promise<OpenRefusal | null> {
        const refusal = await this.open(path, false);
        if (!refusal) {
            await this.inTurn(() => this.save(path));
        }
        return refusal;
    }

    /** Shares all text files, up to a limit */
    async pullAll(): Promise<void> {
        if (this.pulling) {
            return;
        }
        this.pulling = true;
        try {
            const paths = (await this.inTurn(() => this.list(LIST_LASTS)).catch(() => null))?.files ?? [];
            let count = 0;
            for (const path of [...paths].sort()) {
                if (!this.active) {
                    return;
                }
                if (this.entries.has(path) || this.problem(path) || looksBinary(path)) {
                    continue;
                }
                const refusal = count < MAX_PULLED ? await this.open(path, true) : "limit";
                if (refusal === "limit") {
                    this.options.notice({ kind: "limit", reason: "Not all files were shared: the folder is too large" });
                    return;
                }
                count += refusal ? 0 : 1;
            }
        } finally {
            this.pulling = false;
        }
    }

    /** The files that may be shown to others. `age`: how old the list may be. Only from inside the queue */
    private async list(age: number) {
        const { env, folder } = this.options;
        if (!this.known || env.now() - this.known.at > age) {
            const files = (await this.asked("read", () => folder.list())).filter((path) => !this.problem(path));
            const old = this.known?.files;
            this.known = { files: new Set(files), folds: foldsOf(files), at: env.now() };
            if (!old || old.size !== files.length || files.some((path) => !old.has(path))) {
                this.options.listed();
            }
        }
        return this.known;
    }

    listFiles(age: number): Promise<ReadonlySet<string> | null> {
        return this.inTurn(async () => this.active ? (await this.list(age)).files : null).catch(() => null);
    }

    size(path: string): Promise<number | null> {
        return this.active && !this.problem(path) ? this.options.folder.size(path).catch(() => null) : Promise.resolve(null);
    }

    // ---- changes on the disk ------------------------------------------------------------------------------

    private lookSoon(after = LOOK_EVERY) {
        this.looking = this.options.env.setTimeout(() => {
            void this.look().catch(() => {}).then(() => {
                if (this.active) {
                    this.lookSoon(this.changing.size ? SETTLE : LOOK_EVERY);
                }
            });
        }, after);
    }

    /** Asks for dates and sizes only. What is found goes through the same queue as a save */
    private async look() {
        const { env, folder } = this.options;
        // Also while no file is shared
        await this.allowed();
        const all = [...this.entries.keys()];
        const from = this.lookFrom < all.length ? this.lookFrom : 0;
        this.lookFrom = from + LOOK_AT_MOST;
        for (const path of new Set([...all.slice(from, this.lookFrom), ...this.changing.keys(), ...this.retries.keys()])) {
            if (!this.active) {
                return;
            }
            const retry = this.retries.get(path);
            if (this.dirty.has(path) || retry && retry.at > env.now()) {
                continue;
            }
            if (retry) {
                await this.inTurn(() => this.save(path));
                continue;
            }
            if (!this.options.bases.has(path) || this.problem(path)) {
                continue;
            }
            let looks: string;
            try {
                looks = await this.asked("read", () => folder.version(this.usable(path))) ?? GONE;
            } catch {
                continue;
            }
            if (looks === this.seen.get(path)) {
                this.changing.delete(path);
            } else if (this.changing.get(path) !== looks) {
                this.changing.set(path, looks);
            } else {
                this.changing.delete(path);
                await this.inTurn(() => this.save(path));
            }
        }
    }
}

/** `a/b/c` is in `a/b` and in `a` */
function ancestors(path: string): string[] {
    return path.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"));
}

function foldsOf(files: string[]): Map<string, string> {
    const names = new Set(files.flatMap((path) => [...ancestors(path), path]));
    return new Map([...names].map((name) => [foldPath(name), name]));
}

/** Why a text cannot be written, or null. With a zero in it, it would not be read as text again */
function unfit(text: string): "too-large" | "not-text" | null {
    return text.slice(0, 8192).includes("\0") ? "not-text" :
        3 * text.length > MAX_SAVED_BYTES && byteLength(text) > MAX_SAVED_BYTES ? "too-large" : null;
}

/** Not a version that a folder gives */
const GONE = "\0gone";

const BINARY = new Set(("png jpg jpeg gif webp avif bmp ico icns tif tiff psd heic pdf zip gz tgz bz2 xz 7z rar tar jar war apk dmg iso " +
    "woff woff2 ttf otf eot mp3 mp4 m4a mov avi mkv webm wav flac ogg wasm exe dll so dylib o a class pyc bin dat db sqlite sqlite3 " +
    "doc docx xls xlsx ppt pptx key numbers pages").split(" "));

/** By the name. Whether it is text is known when it has been read */
export function looksBinary(path: string): boolean {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    return dot > 0 && BINARY.has(name.slice(dot + 1).toLowerCase());
}
