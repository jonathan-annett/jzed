/**
 * The `aceedit:` filesystem: the files of a shared session. Documents that are open in the
 * editor are bound to the shared text instead (`session_live.ts`).
 *
 * Reads and writes go to the shared document as whole texts. The document is in
 * this page, so checking a file and changing it is one step that nothing can come
 * between; what other devices do meanwhile is merged by Yjs. That somebody
 * changed a file since the editor read it shows only through `expected`.
 *
 * Paths have a slash in front here and none in the session. Everything in the
 * session is a stranger's: paths have been checked by the library, and nothing
 * from it goes into a message as markup.
 *
 * A write is in the session when it resolves. It is NOT known to be on the disk
 * of the device that shares the folder: see `session_disk.ts`.
 *
 * A holder that can shares the list of its whole folder (`session/folder.ts`).
 * The files of it whose text is not in the session are listed here as well, but
 * only opening one in the editor asks for its text. No other reading does.
 */
import type {
    FileSystemBackend, FileWatcher, FsCapabilities, FsPath, LineChange, LiveHost, LiveText, RecoveryStore
} from "../../types/fs";
import type { Ace } from "ace-builds";
import type { EndReason, FilesChange, OpenOutcome, Session, SessionErrorCode } from "../session/index.ts";
import { cleanPath, projectFileRefusal } from "../sandbox/policy.ts";
import { FsError } from "./fs_error.ts";
import { mergeLines } from "./merge.ts";
import { LiveDocument, type LiveTrouble, type TextTools } from "./session_live.ts";

/** The editor's state file: kept in this browser, never in the session */
export const STATE_PATH = "/.zedstate";

/** Something the user has to be told. Paths are a stranger's text */
export type SessionTrouble =
    | LiveTrouble
    /** The holder has stopped saving this file */
    | { kind: "too-large"; path: FsPath }
    /** Changes may not arrive, and unless the holder has `split-sync`, no other device may be able to join */
    | { kind: "session-too-large"; joinable: boolean }
    /** One of the two is over: the holder can do more than was known */
    | { kind: "fits"; path?: FsPath }
    /** The holder's folder has more files than its list */
    | { kind: "list-cut"; count: number }
    /** Names that are one file on many disks */
    | { kind: "clash"; paths: FsPath[] }
    /** Entries of the session that are not used, for their name or content */
    | { kind: "refused"; count: number }
    /** The offline copy could not be written */
    | { kind: "storage" }
    | { kind: "cannot-sync" }
    /** What this browser kept of the session could not be deleted */
    | { kind: "not-deleted" }
    | { kind: "ended"; reason: EndReason };

/** What `SessionFs` needs besides the session */
export interface SessionFsEnvironment {
    /** Where `/.zedstate` is kept */
    state: {
        read(): Promise<string | undefined>;
        write(json: string): Promise<void>;
    };
    recovery?: RecoveryStore;
    /** Of the library. Without them documents are not bound: they are read and written as files */
    tools?: TextTools;
    report?(trouble: SessionTrouble): void;
    /** Whether the project was deleted in this browser, perhaps by another tab */
    gone?(): boolean;
    /**
     * Changes of others are passed on this much later, together: every key
     * press of theirs is one, and the editor reads the whole file for each.
     */
    notifyDelay?: number;
}

const ONLY_THERE = "can only be done on the computer that shares the folder, not from a shared session";

/** The library's errors in the words of the filesystem contract */
const ERRORS: Partial<Record<SessionErrorCode, ConstructorParameters<typeof FsError>[0]>> = {
    changed: "conflict",
    "file-exists": "exists",
    "file-too-large": "too-large",
    "session-too-large": "too-large",
    "not-synced": "disconnected",
    ended: "disconnected",
    "bad-path": "unsupported",
    "not-plain-text": "unsupported",
    "not-permitted": "permission"
};

const MESSAGES: Partial<Record<SessionErrorCode, string>> = {
    changed: "The file was changed in the session",
    "file-exists": "The session has a file or folder whose name differs only in capitals or accents, or is in the way",
    "file-too-large": "The file would be too large for the session: the other computer would not save it",
    "session-too-large": "The session has no room for more",
    "not-synced": "No other device has answered yet, so it is not known whether there is such a file. Try again when the connection is back",
    ended: "The session has ended",
    "bad-path": "A session cannot have a file with this name",
    "not-plain-text": "This entry of the session is not a text file"
};

/** Why a file of the list was not opened. Shown after "Could not open <path>" */
const NOT_OPENED: Record<Exclude<OpenOutcome, "opened">, [ConstructorParameters<typeof FsError>[0], string]> = {
    away: ["disconnected", "Its text is not in the session yet, and the computer that has the file is not connected. Try again when it is there"],
    "no-answer": ["disconnected", "The other computer did not answer the request for this file. It may be busy, or run a version that does not know such requests. Opening the file there shares it, too"],
    ended: ["disconnected", MESSAGES.ended!],
    "bad-request": ["io", "The other computer did not understand the request for this file"],
    "bad-path": ["unsupported", "The other computer does not accept the name of this file"],
    skipped: ["unsupported", "The other computer does not share files in this folder"],
    "not-found": ["io", "The other computer has no such file any more. The list will follow"],
    "not-text": ["unsupported", "It is not a text file, and a shared session has only text"],
    "too-large": ["too-large", "It is over 1 MB, which is too large to be opened in a shared session"],
    "no-permission": ["permission", "The other computer may not read its folder at the moment. Somebody has to press \"Allow access\" there"],
    busy: ["io", "Too many files are being asked for at the moment. Try again shortly"],
    limit: ["too-large", "The other computer has shared as much on request as it does at a time (50 MB). Opening the folder there again starts anew"],
    failed: ["io", "The other computer could not read the file"]
};

function failure(error: unknown, path: FsPath): unknown {
    // By the code, not the class: the library is not loaded from here
    const { name, code } = (error ?? {}) as { name?: string; code?: SessionErrorCode };
    return name === "SessionError" && code ?
        new FsError(ERRORS[code] ?? "io", path, MESSAGES[code] ?? "The session refused it", { cause: error }) : error;
}

/** The backend for one open session */
export class SessionFs implements FileSystemBackend {
    readonly recovery?: RecoveryStore;
    readonly refuses = {
        delete: "Deleting a file " + ONLY_THERE,
        rename: "Renaming a file " + ONLY_THERE
    };
    readonly openLive?: (path: FsPath, session: Ace.EditSession, host: LiveHost) => LiveText;
    private readonly live = new Set<LiveDocument>();
    /** Whether another device has answered since the project was opened */
    private answered: boolean;
    private readonly watchers = new Map<FsPath, Set<FileWatcher>>();
    /** How often each file has changed since the session was opened */
    private readonly versions = new Map<FsPath, number>();
    /** The version of each file that the editor has read or written */
    private readonly seen = new Map<FsPath, number>();
    /** The file that the editor is saving, or that a bound document is changing, at this moment */
    private saving: FsPath | null = null;
    private readonly changed = new Set<FsPath>();
    private listChanged = false;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private listListener: ((files: FsPath[]) => void) | undefined;
    private toldClashes = "";
    private toldRefused = 0;
    private toldCut = false;
    /** Files, or "" for the whole session, of which it was said that they are too large */
    private readonly toldLarge = new Set<FsPath>();

    constructor(private readonly session: Session, private readonly environment: SessionFsEnvironment) {
        if (environment.recovery) {
            this.recovery = environment.recovery;
        }
        const { tools } = environment;
        if (tools) {
            this.openLive = (path, document, host) => this.bindDocument(tools, path, document, host);
        }
        this.answered = session.state === "synced";
        session.on("state", (state) => {
            this.answered ||= state === "synced";
            this.askForList();
        });
        this.askForList();
        session.on("list", () => {
            this.listChanged = true;
            this.passSoon();
        });
        session.on("features", () => {
            this.askForList();
            this.lookAtSizes();
        });
        session.on("files", (change) => this.onFiles(change));
        session.on("error", ({ code, path }) => {
            if (code === "file-too-large" && path !== undefined) {
                this.toldLarge.add("/" + path);
                environment.report?.({ kind: "too-large", path: "/" + path });
            } else if (code === "session-too-large") {
                this.toldLarge.add("");
                environment.report?.({ kind: code, joinable: session.files.features.has("split-sync") });
            } else if (code === "storage" || code === "cannot-sync" || code === "not-deleted") {
                environment.report?.({ kind: code });
            }
        });
        session.on("ended", (reason) => {
            clearTimeout(this.timer);
            this.live.forEach((document) => document.end());
            this.live.clear();
            environment.report?.({ kind: "ended", reason });
        });
        // Found while the offline copy was loaded, before anybody listened
        for (const { path, tooLarge } of session.files.files()) {
            if (tooLarge) {
                this.toldLarge.add("/" + path);
                environment.report?.({ kind: "too-large", path: "/" + path });
            }
        }
        this.lookAtNames();
    }

    /** The holder is asked for the names of all files whenever a session is opened */
    private askForList(): void {
        if (this.session.state === "synced") {
            this.session.folder.requestList();
        }
    }

    /** Takes back what was said about limits that a newer holder does not have */
    private lookAtSizes(): void {
        const { files } = this.session;
        const large = new Set(files.files().filter(({ tooLarge }) => tooLarge).map(({ path }) => "/" + path));
        for (const path of this.toldLarge) {
            if (path ? !large.has(path) : files.features.has("split-sync")) {
                this.toldLarge.delete(path);
                this.environment.report?.({ kind: "fits", ...(path ? { path } : {}) });
            }
        }
    }

    // ---- paths ----------------------------------------------------------------

    /** The path in the session. Version control data and credentials are closed, as for extensions */
    private shared(path: FsPath): string {
        if (path === "/" || cleanPath(path) !== path) {
            throw new FsError("io", path, "Not a path in the project");
        }
        if (projectFileRefusal(path, false) !== null) {
            throw new FsError("unsupported", path, "Version control data and credentials are not opened in a shared session");
        }
        return path.slice(1);
    }

    /**
     * What to reject with for a path that has no usable file. 404 only if some
     * device has answered on this connection: before that, it may still come.
     */
    private missing(path: FsPath, shared: string): unknown {
        try {
            this.session.files.text(shared);
        } catch (error) {
            if ((error as { code?: SessionErrorCode }).code !== "no-such-file") {
                return failure(error, path);
            }
        }
        if (this.listedOnly(path)) {
            return new FsError("unsupported", path, "Its text is not in the session yet. Opening the file in the editor asks for it");
        }
        return this.session.state === "synced" ? 404 : new FsError("disconnected", path, MESSAGES["not-synced"]!);
    }

    // ---- reading ----------------------------------------------------------------

    async listFiles(): Promise<FsPath[]> {
        if (this.session.state === "ended") {
            throw new FsError("disconnected", "/", MESSAGES.ended!);
        }
        return this.list();
    }

    private list(): FsPath[] {
        const { files, folder } = this.session;
        const shared = files.files().map(({ path }) => path);
        const known = new Set(shared);
        const others = folder.list()?.files.map(({ path }) => path).filter((path) => !known.has(path)) ?? [];
        return [...shared, ...others].sort().map((path) => "/" + path)
            .filter((path) => path !== STATE_PATH && projectFileRefusal(path, false) === null);
    }

    /** See `FileSystemBackend`. The kind is the holder's guess, so opening is still tried */
    listedOnly(path: FsPath): { note: string | null } | null {
        const { files, folder } = this.session;
        const listed = folder.listed(path.slice(1));
        // An entry of the session that cannot be used stays what it is
        if (!listed || files.has(listed.path) || path === STATE_PATH || projectFileRefusal(path, false) !== null) {
            return null;
        }
        return { note: listed.kind === "binary" ? "not text" : listed.kind === "large" ? "too large" : null };
    }

    async fetchFile(path: FsPath): Promise<string> {
        if (this.listedOnly(path)) {
            const { files, folder } = this.session;
            const outcome = files.features.has("open-request") ? await folder.open(this.shared(path)) : "no-answer";
            if (outcome !== "opened") {
                throw new FsError(NOT_OPENED[outcome][0], path, NOT_OPENED[outcome][1]);
            }
        }
        return this.readFile(path);
    }

    unsearched(): string | null {
        const count = this.list().filter((path) => this.listedOnly(path)?.note === null).length;
        return count ? `Only the files whose text is in the session are searched. ${count} more of this folder ${count === 1 ? "is" : "are"} not. ` +
            "The command Session:Get All Files asks the other computer for all of them." : null;
    }

    async readFile(path: FsPath, binary?: boolean): Promise<string> {
        if (path === STATE_PATH) {
            const json = await this.environment.state.read();
            if (json === undefined) {
                throw 404;
            }
            return json;
        }
        const shared = this.shared(path);
        if (!this.session.files.has(shared)) {
            throw this.missing(path, shared);
        }
        if (binary) {
            throw new FsError("unsupported", path, "There is such a file, but a shared session has only text, not the bytes of a file");
        }
        try {
            const text = this.session.files.read(shared);
            this.see(path);
            return text;
        } catch (error) {
            throw failure(error, path);
        }
    }

    async readBytes(path: FsPath): Promise<Uint8Array<ArrayBuffer>> {
        throw new FsError("unsupported", path, "A shared session has only text, not the bytes of a file");
    }

    async openFile(path: FsPath): Promise<File> {
        throw new FsError("unsupported", path, "The files of a shared session cannot be served: it has only text");
    }

    // ---- writing ----------------------------------------------------------------

    private see(path: FsPath): void {
        this.seen.set(path, this.versions.get(path) ?? 0);
    }

    /** Whether the project was deleted by another tab. Then this one lets go of the session too */
    private over(): boolean {
        if (!this.environment.gone?.()) {
            return false;
        }
        // Not `forget()`: the session may have been joined again meanwhile
        void this.session.leave();
        return true;
    }

    /**
     * The one way a whole file is written. `expected` gets the text that is there
     * and returns the one that the new text was made from, if that is known.
     */
    private put(path: FsPath, content: string, expected: (current: string) => string | undefined): string | void {
        if (this.over()) {
            throw new FsError("disconnected", path, MESSAGES.ended!);
        }
        const shared = this.shared(path);
        const { files } = this.session;
        let now: string;
        try {
            if (files.has(shared)) {
                const current = files.read(shared);
                if (current === content) {
                    this.see(path);
                    return;
                }
                const from = expected(current);
                if (from === undefined) {
                    throw new FsError("conflict", path, MESSAGES.changed!);
                }
                now = files.write(shared, content, { expected: from });
            } else {
                // If the holder has such a file that nobody has read, it keeps both (5.3)
                const reason = this.listedOnly(path) && this.session.state === "synced" ? 404 : this.missing(path, shared);
                if (reason !== 404) {
                    throw reason;
                }
                files.create(shared, content);
                now = files.read(shared);
            }
        } catch (error) {
            throw failure(error, path);
        }
        this.see(path);
        if (now !== content) {
            return now;
        }
    }

    /** Creates a file, or replaces one whose present content has been seen */
    async writeFile(path: FsPath, content: string, binary?: boolean): Promise<void> {
        if (path === STATE_PATH) {
            return this.environment.state.write(content);
        }
        if (binary) {
            throw new FsError("unsupported", path, "Only text can be written into a shared session");
        }
        this.put(path, content, (current) => this.seen.get(path) === (this.versions.get(path) ?? 0) ? current : undefined);
    }

    async writeChecked(path: FsPath, content: string, expected: string | undefined): Promise<string | void> {
        if (path === STATE_PATH) {
            return this.environment.state.write(content);
        }
        return this.asOurs(path, () => this.put(path, content, () => expected));
    }

    /** What `change` does to the file is no news to the editor, whose own doing it is */
    private asOurs<T>(path: FsPath, change: () => T): T {
        const before = this.saving;
        this.saving = path;
        try {
            return change();
        } finally {
            this.saving = before;
        }
    }

    // ---- documents that are open ------------------------------------------------

    private bindDocument(tools: TextTools, path: FsPath, document: Ace.EditSession, host: LiveHost): LiveText {
        const { session, environment } = this;
        const live: LiveDocument = new LiveDocument(path, document, host, {
            ...tools,
            text: (path) => session.files.text(this.shared(path)),
            origin: session.files.origin,
            ours: (path, change) => this.asOurs(path, change),
            mayChange: () => !this.over(),
            answered: () => this.answered,
            keep: (path, text) => environment.recovery?.keep(path, text, undefined),
            report: (trouble) => environment.report?.(trouble),
            released: () => this.live.delete(live)
        });
        this.live.add(live);
        return live;
    }

    async deleteFile(path: FsPath): Promise<void> {
        throw new FsError("unsupported", path, this.refuses.delete);
    }

    async rename(from: FsPath): Promise<void> {
        throw new FsError("unsupported", from, this.refuses.rename);
    }

    merge(base: string, mine: string, theirs: string): LineChange | null | "conflict" {
        return mergeLines(base, mine, theirs);
    }

    // ---- watching ---------------------------------------------------------------

    watchFileList(listener: (files: FsPath[]) => void): void {
        this.listListener = listener;
    }

    watchFile(path: FsPath, callback: FileWatcher): void {
        if (path === STATE_PATH) {
            return;
        }
        let callbacks = this.watchers.get(path);
        if (!callbacks) {
            this.watchers.set(path, callbacks = new Set());
        }
        callbacks.add(callback);
    }

    unwatchFile(path: FsPath, callback: FileWatcher): void {
        const callbacks = this.watchers.get(path);
        callbacks?.delete(callback);
        if (callbacks?.size === 0) {
            this.watchers.delete(path);
        }
    }

    async getCacheTag(path: FsPath): Promise<string> {
        const shared = this.shared(path);
        if (!this.session.files.has(shared)) {
            throw this.missing(path, shared);
        }
        return String(this.versions.get(path) ?? 0);
    }

    getCapabilities(): FsCapabilities {
        return {};
    }

    private onFiles(change: FilesChange): void {
        const { added, removed, replaced, changed, local } = change;
        // Copied: a document that is moved leaves
        [...this.live].forEach((document) => document.filesChanged(change));
        for (const path of new Set([...added, ...removed, ...replaced, ...changed].map((shared) => "/" + shared))) {
            this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
            // A document that is bound shows every change at once
            if ([...this.live].some((document) => document.shows(path))) {
                this.see(path);
            }
            // The editor's own save is no news to it
            if (!(local && path === this.saving)) {
                this.changed.add(path);
            }
        }
        this.listChanged ||= added.length + removed.length > 0;
        this.passSoon();
    }

    private passSoon(): void {
        this.timer ??= setTimeout(() => this.pass(), this.environment.notifyDelay ?? 250);
    }

    /** Tells the watchers. What counts is how things are now: a file may have gone and come back */
    private pass(): void {
        this.timer = undefined;
        const paths = [...this.changed];
        this.changed.clear();
        for (const path of paths) {
            const callbacks = [...this.watchers.get(path) ?? []];
            const gone = !this.session.files.has(path.slice(1));
            if (gone) {
                this.watchers.delete(path);
            }
            callbacks.forEach((callback) => callback(path, gone ? "deleted" : "changed"));
        }
        if (this.listChanged) {
            this.listChanged = false;
            this.lookAtNames();
            this.listListener?.(this.list());
        }
    }

    private lookAtNames(): void {
        const list = this.session.folder.list();
        if (list?.cut && !this.toldCut) {
            this.environment.report?.({ kind: "list-cut", count: list.files.length });
        }
        this.toldCut = !!list?.cut;
        const paths = this.session.files.files().filter(({ clash }) => clash).map(({ path }) => "/" + path);
        if (paths.length && paths.join("\n") !== this.toldClashes) {
            this.environment.report?.({ kind: "clash", paths });
        }
        this.toldClashes = paths.join("\n");
        const count = this.session.files.refused().length;
        if (count > this.toldRefused) {
            this.environment.report?.({ kind: "refused", count });
        }
        this.toldRefused = count;
    }
}
