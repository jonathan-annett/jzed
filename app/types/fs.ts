/**
 * Filesystem backend contract: what every module in `app/js/fs/` provides as
 * the `fs` service, typed from the backends and their callers.
 *
 * Where backends disagree, the type is what callers rely on and the difference
 * is described on the member.
 *
 * NOT FOUND. A backend rejects with the number `404` if, and only if, it knows
 * that the file does not exist. Every other failure (permission, network,
 * timeout, content that cannot be decoded, storage errors) rejects with
 * something else. Callers depend on this: only `404` lets the editor open a new
 * empty document or write without comparing with what is there.
 *
 * Error convention: a rejection value is whatever the backend had to hand,
 * most often a bare HTTP-like status *number*. The local folder backend rejects
 * with `404` or with an `FsError` ({@link FsErrorCode}). Callers test only
 * these, and `code === "conflict"` or `"permission"`:
 *
 * - `404`: the file does not exist (`poll_watcher` reports "deleted").
 * - `410`: the backend is gone (`poll_watcher` reports "disconnected"). No
 *   backend in the tree produces it itself; only a server could.
 * - `405`: writing is not supported (`state.save` ignores it).
 *
 * Anything else is "some error". Other values seen: `500` (web file mode),
 * a jQuery XHR object (GitHub API failures), a `DOMException` (IndexedDB) and
 * a `TypeError` (content that is not UTF-8).
 */
import type { Ace } from "ace-builds";
import type { ConfigArchive } from "../js/fs/config_archive.ts";

/** A file path inside a project: absolute, "/"-separated, e.g. `/src/a.js`. */
export type FsPath = string;

/**
 * Binary data as a JavaScript string with one character (0 to 255) per byte.
 * This is how `readFile(path, true)` returns and `writeFile(path, s, true)`
 * accepts binary content. See `fs/util.js` for the conversions.
 */
export type BinaryString = string;

/** Why an `FsError` (`app/js/fs/fs_error.ts`) was thrown. Not found is `404`. */
export type FsErrorCode =
    /** The file is not what the editor last read or wrote: nothing was written */
    | "conflict"
    /** The target of a create or rename is taken */
    | "exists"
    /** The user has not allowed access, or has taken it back */
    | "permission"
    /** The project itself cannot be reached (folder moved, drive removed) */
    | "disconnected"
    /** The user has made the project read only: nothing was written. The message is the sentence for the user */
    | "read-only"
    | "unsupported"
    | "too-large"
    | "io";

/** What `stat` knows about a path */
export interface FileStat {
    kind: "file" | "directory";
    /** Bytes; 0 for a directory */
    size: number;
    /** Milliseconds since 1970; 0 for a directory */
    modified: number;
    /** Changes when the file does; only equality is meaningful */
    version: string;
}

/** Replace `remove` lines at line `start` with `lines` */
export interface LineChange {
    start: number;
    remove: number;
    lines: string[];
}

/** Unsaved text kept in the browser */
export interface RecoveryCopy {
    /** Identifies the copy within its store */
    key: string;
    path: FsPath;
    text: string;
    /** The file as the editor last saw it; absent for a file not yet written */
    base?: string;
    /** `Date.now()` when the copy was taken */
    savedAt: number;
}

/** Copies of unsaved text of one project (`app/js/fs/recovery.ts`) */
export interface RecoveryStore {
    /** Replaces the copy of `path`, at once */
    keep(path: FsPath, text: string, base: string | undefined): void;
    /** Removes the copy this tab made of `path` */
    drop(path: FsPath): void;
    /** Every copy of the project, newest first */
    list(): Promise<RecoveryCopy[]>;
    discard(copy: RecoveryCopy): Promise<void>;
}

/** What the editor does for a document that is bound to a shared text */
export interface LiveHost {
    /** Height of a line and of the editor in pixels, or null if nothing is shown */
    view(): { lineHeight: number; height: number } | null;
    /** A change that was not made in this document has been put into it */
    received(): void;
    /** `state` or `readOnly` is another than before */
    stateChanged(): void;
    /** The file has this name now. The document is released: the new path has to be opened */
    moved(to: FsPath): void;
}

/** In a document of the editor, as in ACE */
export interface Place {
    row: number;
    column: number;
}

/** An open document whose text others change too (`app/js/fs/session_live.ts`) */
export interface LiveText {
    /**
     * `live`: every change goes to the others at once, so nothing is ever unsaved.
     * `removed`: the file is not in the session; it is live again if it comes back.
     * `ended`: for good.
     */
    readonly state: "live" | "removed" | "ended";
    readonly path: FsPath;
    readonly readOnly: boolean;
    /** While changes of others are being put into the document, or undo changes it: no edit to be answered */
    readonly receiving: boolean;
    /** Binds the document, whose text was made from `base`. Throws if the file is not only text */
    start(base: string, own?: boolean): void;
    /** Changes only what differs, as an edit of this user */
    setText(text: string): void;
    /** Puts in a text made from `base`. False if it cannot be combined with what is there now */
    combine(text: string, base: string | undefined): boolean;
    /** Where a place is in the shared text, whose line breaks can be of another length. Only while `live` */
    offset(place: Place): number;
    /** The opposite. Null if it is inside a line break, or nowhere */
    place(offset: number): Place | null;
    release(): void;
}

/** The status numbers that callers or backends give a meaning to. */
export type FsStatus = 404 | 405 | 410 | 500;

/**
 * An opaque version marker for a file. Only equality is meaningful. It is a
 * random token (browser), an HTTP `ETag` (web, `null` when the server sends
 * none), a timestamp or git hash (GitHub), or a constant (static, textarea).
 */
export type CacheTag = string | null;

/** What a watcher is told. */
export type WatchEventKind = "changed" | "deleted" | "disconnected" | "error";

/**
 * A file watcher callback. Identity matters: the same function object must be
 * passed to `unwatchFile`.
 */
export type FileWatcher = (path: FsPath, kind: WatchEventKind) => void;

/**
 * Optional features of a backend. An absent flag means unsupported. Commands
 * name these keys in `requiredCapabilities`.
 */
export interface FsCapabilities {
    /** `run()` exists and works. Set by a zedd or zedrem server. */
    run?: boolean;
    /** The version control members exist. Set only by the GitHub backend. */
    scm?: boolean;
}

/** Paths that differ from the last commit (GitHub backend). */
export interface LocalChanges {
    added: FsPath[];
    modified: FsPath[];
    deleted: FsPath[];
}

/** A branch created by `createBranch`, ready to be opened as a project. */
export interface BranchInfo {
    /** Project URL, `gh:owner/repo:branch`. */
    id: string;
    repo: string;
    branch: string;
}

/**
 * The `fs` service.
 *
 * Every method is called on the backend object, so implementations may use
 * `this`, though none of the current ones relies on callers binding it.
 */
export interface FileSystemBackend {
    /**
     * All files in the project, recursively. Directories are not listed and
     * empty directories do not exist. Order is unspecified. The union backend
     * never rejects: a layer that fails is logged and left out.
     */
    listFiles(): Promise<FsPath[]>;

    /**
     * Reads a whole file. Text is decoded as UTF-8; with `binary` true the
     * result is a {@link BinaryString}. The GitHub and textarea backends ignore
     * `binary`. Rejects with `404` when the file does not exist (see NOT FOUND
     * above). The browser, web and GitHub backends reject text that is not
     * UTF-8; the static backend does not.
     */
    readFile(path: FsPath, binary?: boolean): Promise<string>;

    /**
     * Creates or replaces a whole file, creating parent directories as needed.
     * Most backends have no conflict check: last write wins. The local folder
     * backend rejects with `FsError` "conflict" rather than replace content it
     * has not read or written. The resolved value differs between backends and
     * must be ignored. Read-only backends reject with `405`. The GitHub backend
     * ignores `binary`.
     */
    writeFile(path: FsPath, content: string | BinaryString, binary?: boolean): Promise<void>;

    /**
     * Deletes one file. Deleting a missing file resolves on the browser
     * backend. The resolved value must be ignored.
     *
     * The union backend resolves when the first layer is the browser store, even if the file
     * exists only in a read-only layer below and therefore stays.
     */
    deleteFile(path: FsPath): Promise<void>;

    /**
     * Calls `callback` when the file changes on the backend. Implemented by
     * polling (`fs/poll_watcher.js`); a no-op on static and textarea. After
     * "deleted" the watcher is dropped. The first poll of a path that was never
     * read through this backend reports "changed". The union backend with
     * `watchSelf` also reports its own writes.
     */
    watchFile(path: FsPath, callback: FileWatcher): void;

    /**
     * Removes a watcher. A callback that is not registered for `path` is
     * ignored.
     */
    unwatchFile(path: FsPath, callback: FileWatcher): void;

    /**
     * The current version marker. Rejects with `404` when the file is gone.
     * Callers are the poll watcher and the union backend only.
     */
    getCacheTag(path: FsPath): Promise<CacheTag>;

    /**
     * Synchronous. The web backend fetches capabilities in the background, so
     * an early call can see `{}`. The union backend always returns `{}`,
     * hiding the capabilities of its layers.
     */
    getCapabilities(): FsCapabilities;

    /**
     * Runs a program on the machine that holds the files. Web backend only;
     * present only there, and usable only when `getCapabilities().run`.
     * `command` is the argument vector. Resolves with the program's output.
     */
    run?(command: string[], stdin?: string): Promise<string>;

    /*
     * The members below are the parts of the version 2 design that exist. All
     * are optional; `fs/local.ts` provides them, `fs/session_fs.ts` some.
     */

    /**
     * Writes text only over what the editor knows: the file must still hold
     * `expected` (or already `content`), checked as late as the backend can.
     * With `expected` absent the file must not exist. A file that has been
     * deleted is created. Otherwise rejects with `FsError` "conflict" and
     * writes nothing. The session manager saves through this when present.
     * Resolves with the text that the file has now if the backend had to store
     * another than `content` (a shared file keeps its kind of line break): the
     * editor then shows that one.
     */
    writeChecked?(path: FsPath, content: string, expected: string | undefined): Promise<string | void>;
    /**
     * What this backend never does, with the sentence that tells the user so.
     * Asked before anything is changed: renaming is writing the new file and
     * deleting the old one, which must not stop half-way. "write": no file can
     * be made or changed; only the file tree asks that. "edit": the user has
     * made the whole project read only, so its documents take no typing and no
     * command that changes text either; a backend that says this refuses every
     * write itself, with `FsError` "read-only". It can come and go while the
     * project is open: who sets it tells the session manager (`refusalsChanged`).
     */
    refuses?: Readonly<Partial<Record<"delete" | "rename" | "write" | "edit", string>>>;
    /**
     * Only a project that was just made of files from elsewhere (a zip, a repository) and has never been opened
     * has this. The session manager calls it once, when the editor has started. It notes that the project has
     * been opened, and resolves to the file to show in place of the start page, with whether its preview is wanted;
     * to null if there is none, or if the project was opened before after all (in another tab). It only reads files.
     */
    firstOpening?: () => Promise<{ path: FsPath; preview: boolean } | null>;
    /**
     * For files that several people edit at once: the document is bound to the
     * shared text. It is then neither watched nor written through this contract,
     * except to create the file. Null: this file is not shared, so it stays an
     * ordinary one. A folder has this only while it is being shared from here.
     */
    openLive?(path: FsPath, session: Ace.EditSession, host: LiveHost): LiveText | null;
    /** Three-way merge for a file changed on disk under unsaved edits */
    merge?(base: string, mine: string, theirs: string): LineChange | null | "conflict";
    /** Where unsaved text is kept in case the page goes away */
    recovery?: RecoveryStore;
    stat?(path: FsPath): Promise<FileStat>;
    readBytes?(path: FsPath): Promise<Uint8Array<ArrayBuffer>>;
    /**
     * The file for somebody else than the editor (the static server). Unlike
     * every other way to read, it leaves no record that the editor has seen the
     * content, which is what allows a later write to replace it. Rejects with
     * `404` for anything that is not a file, and for `/.zedstate`.
     */
    openFile?(path: FsPath): Promise<File>;
    /**
     * Guarded like `writeFile` unless an option says otherwise: `ifAbsent`
     * creates only, `ifVersion` (from `stat`) replaces only that version.
     */
    writeBytes?(path: FsPath, data: Uint8Array, options?: WriteOptions): Promise<void>;
    /** Moves a file. Rejects with "exists" unless `overwrite`. */
    rename?(from: FsPath, to: FsPath, options?: { overwrite?: boolean }): Promise<void>;
    /** True if two different paths name one file (case-insensitive disks) */
    isSameFile?(a: FsPath, b: FsPath): Promise<boolean>;
    /**
     * Like `listFiles`, but resolves with what has been found after `budget`
     * milliseconds. In that case `complete` is called with the full list later.
     */
    listFilesSoon?(budget: number, complete: (files: FsPath[]) => void): Promise<FsPath[]>;
    /** Calls `listener` when files may have appeared or gone */
    watchFileList?(listener: (files: FsPath[]) => void): void;
    /**
     * For a file that is in the list although its content is not at hand (a shared
     * session): `readFile` rejects for it, and only `fetchFile` can get it. `note`
     * says in a few words why it probably cannot be opened. Null for all others.
     */
    listedOnly?(path: FsPath): { note: string | null } | null;
    /** `readFile` for a file that the user opens. It may ask another computer for it, and take a while */
    fetchFile?(path: FsPath): Promise<string>;
    /** What a search through all files misses, as a sentence for the user, or null */
    unsearched?(): string | null;

    /** True only on `fs/empty.js`, used by the project picker. */
    isEmpty?: boolean;

    /**
     * GitHub only (`scm`). Commits all local changes except `/.zedstate` to the
     * branch. `committer` is sent as the commit author and is never passed by
     * current callers.
     */
    commit?(message: string, committer?: unknown): Promise<void>; // TODO(types): GitHub author object
    /** GitHub only (`scm`). Discards all local changes and cached blobs. */
    reset?(): Promise<void>;
    /** GitHub only (`scm`). Needs `listFiles` to have run first. */
    getLocalChanges?(): Promise<LocalChanges>;
    /** GitHub only (`scm`). Branches from the last seen commit. */
    createBranch?(name: string): Promise<BranchInfo>;
}

/** The backend after `getCapabilities().scm` has been checked. */
export type ScmFileSystem = FileSystemBackend &
    Required<Pick<FileSystemBackend, "commit" | "reset" | "getLocalChanges" | "createBranch">>;

/** The helper returned by `fs/poll_watcher.js`, used inside backends. */
export interface PollWatcher {
    watchFile(path: FsPath, callback: FileWatcher): void;
    unwatchFile(path: FsPath, callback: FileWatcher): void;
    /** Records the tag last seen, so that the next poll does not report it. */
    setCacheTag(path: FsPath, tag: CacheTag): void;
    clearTagCache(): void;
    /** Suspends polling of a path during a write, for at most 30 seconds. */
    lockFile(path: FsPath): void;
    unlockFile(path: FsPath): void;
}

/** Options of `fs/browser.js` (IndexedDB). */
export interface BrowserFsOptions {
    /** One database per namespace, named `zed-fs-<namespace>`. */
    namespace: string;
    /** With `url`, the project is added to the recent projects; give both. */
    title?: string;
    url?: string;
}

/** Options of `fs/local.ts` (a folder on this device) */
export interface LocalFsOptions {
    /** Project URL, `local:<id>` */
    url: string;
    /** Name shown in the recent projects; the folder name if absent */
    title?: string;
}

/** Options of `LocalFs.writeBytes` */
export interface WriteOptions {
    ifAbsent?: boolean;
    ifVersion?: string;
}

/** Options of `fs/static.js` (read-only files served over HTTP). */
export interface StaticFsOptions {
    /** Base URL; `<url>/all` must list the files, one per line. */
    url: string;
    /**
     * Paths for which this returns true are recorded in the global
     * `window.readOnlyFiles` when read; sessions opened later for the same
     * path, from any backend, are read-only.
     */
    readOnlyFn?: (path: FsPath) => boolean;
    /** Paths reported missing without a request. */
    optionalFiles?: FsPath[];
    /** Archives of the folder's files, read instead of asking for them one by one. */
    archive?: ConfigArchive;
}

/** Options of `fs/union.js`. */
export interface UnionFsOptions {
    /**
     * Layers, tried in order. The next is tried only when a read rejects with
     * `404`, or a write or delete with `405`; any other error is reported.
     */
    fileSystems: FileSystemBackend[];
    /** Report this object's own writes to watchers. */
    watchSelf?: boolean;
}

/** Options of `fs/web.js` (zedd or zedrem over HTTP). */
export interface WebFsOptions {
    url: string;
    user?: string;
    pass?: string;
    /** Add the project to the recent projects, under `fullUrl`. */
    keep?: boolean;
    fullUrl?: string;
}

/** Options of `fs/textarea.js` (Chrome extension only; not reachable on web). */
export interface TextareaFsOptions {
    text: string;
    id: string;
}

/*
 * DESIGN NOTE: version 2 of this contract (a target for new backends; the
 * optional members of `FileSystemBackend` above are the parts that exist).
 *
 * - Data is `Uint8Array` in and out. Text is a thin layer above the backend
 *   (`readText`/`writeText`, UTF-8, keeping the BOM and line endings, and
 *   refusing to decode invalid input rather than corrupting it). No binary
 *   strings.
 * - `stat(path)` returns `{ kind: "file" | "directory", size, modified,
 *   version }`. `version` replaces `getCacheTag`. It must be cheap: for File
 *   System Access, `lastModified` plus `size`; for the agent, mtime, size and
 *   a content hash when those are ambiguous.
 * - Optimistic concurrency: `read` returns `{ data, version }`, and
 *   `write(path, data, { ifVersion })` fails with `conflict` when the file has
 *   changed, `{ ifAbsent: true }` creates only. Writes are atomic (temporary
 *   file and rename, or `createWritable`, which commits on close). `write`
 *   resolves with the new version, so a backend never reports its own write as
 *   a change.
 * - `rename(from, to, { overwrite })` and `delete(path, { ifVersion })`.
 *   Rename replaces today's read, write, delete sequence in `file.js`.
 * - `list(dir, { recursive })` returns entries with kinds, so that large
 *   trees can be listed lazily and empty directories can be shown.
 * - Typed errors: `class FsError extends Error { code: "not-found" |
 *   "conflict" | "exists" | "read-only" | "permission" | "disconnected" |
 *   "unsupported" | "too-large" | "io"; path }`. Callers must create a new
 *   empty buffer only on "not-found", never on any failure.
 * - `watch(path, listener)` returns an unsubscribe function, which removes the
 *   identity problem of `unwatchFile`. Events carry the new version.
 * - Capabilities are known when the backend is handed over (no background
 *   fetch) and include `write`, `watch`, `rename`, `run`, `scm`.
 * - Every operation accepts an `AbortSignal`; `dispose()` stops timers and
 *   connections.
 * - File System Access needs a permission step: a `reconnect()` that must be
 *   called from a user gesture, and a "permission" error that leads to it.
 * - The extension API (`zed/fs`) keeps its current shape; an adapter maps it
 *   onto version 2.
 */
