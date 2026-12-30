/**
 * The extension sandbox protocol and the `zed/*` API: the compatibility
 * contract for the extensions under `app/config/`.
 *
 * Host: `app/js/sandbox/host.ts` and `app/js/sandbox/zed/*.ts`.
 * Worker: `app/sandbox/worker.js`, on the sandbox origin. Each worker has a
 * `MessagePort` of its own to the host. The host treats every message from it
 * as hostile; who may do what is in docs/sandbox-isolation.md.
 * Extension side: `app/config/api/zed/*.js`.
 *
 * VALUES cross by structured clone. A value holding functions cannot cross.
 * In an answer to an API call the host then rejects the call; in a command's
 * own result (worker to host) the message is never sent and the command never
 * settles.
 *
 * TWO id sequences exist for each worker, one per direction: the host numbers
 * command invocations, the worker its API requests. A reply carries the request's number in `replyTo`. Ids start at 1,
 * and both sides recognise a reply by a truthy `replyTo`.
 *
 * ERRORS. Worker side: an API call rejects when `err` is neither `undefined`
 * nor `null`. Host side: a command rejects only when `err` is truthy, so a
 * script that rejects with `undefined`, `0` or `""` counts as success.
 */
import type { Position, Range } from "./ace";
import type { CommandSpec, InputValues, Preferences, ScrollPosition, ZedMode, ExpandedConfiguration } from "./config";
import type { FsCapabilities, FsPath, BinaryString } from "./fs";

/* ---------------------------------------------------------------- messages */

/**
 * What a command script receives: the whole command spec, overlaid with the
 * extra arguments of the call (if any), plus the two fields below.
 */
export type CommandInfo = CommandSpec & {
    /** `session.filename` of the session the command runs on. */
    path: FsPath;
    /** One entry per name in the spec's `inputs`; unknown names are `undefined`. */
    inputs: Partial<InputValues>;
};

/**
 * Host to worker: run a command script. `scriptUrl` must be a path in the
 * configuration filesystem, or http(s) if the user's `allowRemoteScripts`
 * preference is on; extra arguments cannot replace it, `sandbox` or `inputs`.
 */
export interface HostToWorkerCommand {
    id: number;
    /** `scriptUrl` as a module name for the worker's loader: `configfs!/...` or `configfs!https://...`. */
    url: string;
    data: CommandInfo;
}

/** Host to worker: answer to an API request. Exactly one of the two is set. */
export interface HostToWorkerReply {
    replyTo: number;
    result?: unknown;
    err?: unknown;
}

export type HostToWorkerMessage = HostToWorkerCommand | HostToWorkerReply;

/** Worker to host: call a `zed/*` method. */
export interface WorkerToHostRequest {
    type: "request";
    id: number;
    /** Must match `^zed/[a-z_]+$`, or the host replies "No such module: ...". */
    module: string;
    /** Must be an own property of the module, or "No such method: ...". */
    call: string;
    args: unknown[];
}

/** Worker to host: a `console` call or uncaught error. No reply. */
export interface WorkerToHostLog {
    type: "log";
    level: "log" | "warn" | "error" | "info";
    /** The arguments joined into one string; objects as JSON5. */
    message: string;
}

/** Worker to host: the outcome of a command. */
export interface WorkerToHostCommandReply {
    replyTo: number;
    result?: unknown;
    err?: unknown;
}

/** Worker to host, first of all: the scripts are loaded. */
export interface WorkerToHostReady {
    type: "ready";
}

export type WorkerToHostMessage = WorkerToHostReady | WorkerToHostRequest | WorkerToHostLog | WorkerToHostCommandReply;

/**
 * The function a command module exports. It is an AMD or CommonJS-style
 * module; `require("zed/x")` is rewritten to load `/api/zed/x.js` from the
 * configuration filesystem.
 */
export type CommandScript = (info: CommandInfo) => unknown;

/** Installed by the worker as `self.sandboxRequest`. */
export type SandboxRequest = (module: `zed/${string}`, call: string, args: unknown[]) => Promise<unknown>;

/* ------------------------------------------------------------ result types */

/** A marker in the gutter; with `endColumn` also an underline. */
export interface Annotation {
    row: number;
    column: number;
    /** e.g. "error", "warning", "info". */
    type: string;
    text: string;
    /** Exclusive end column on the same row. */
    endColumn?: number;
}

/** One entry of the project symbol index (`symbols` object store). */
export interface SymbolTag {
    symbol: string;
    /** Where in the file, as understood by `lib/locator.js`: a line number, "/text" or "|text". */
    locator: string | number;
    /** Must equal the indexed file, or the entry is not replaced later. */
    path: FsPath;
    /** Used as the icon name, e.g. "function", "type". */
    type: string;
}

/** A stored {@link SymbolTag}. */
export type SymbolRecord = SymbolTag & { id: string; symbol_lc: string };

export interface SymbolQuery {
    /** Matched case-insensitively at the start of the symbol. */
    prefix?: string;
    path?: FsPath;
    limit?: number;
}

/** What a `complete` handler returns a list of. */
export interface CompletionResult {
    name: string;
    value: string;
    snippet?: string;
    meta?: string;
    score?: number;
    icon?: string;
}

/** What an `action` handler returns a list of. */
export interface ActionResult {
    caption: string;
    /** Command to run when chosen. */
    command: string;
    /** Merged into that command's `info`. */
    info?: object;
}

/** Options of `zed/http` post, put and del: passed to `jQuery.ajax`. */
export interface HttpRequestOptions {
    headers?: Record<string, string>;
    data?: unknown; // TODO(types): anything jQuery accepts
    /**
     * Expected response type. The wrapper's documentation calls this `type`,
     * but the host reads `dataType`; `type` is ignored.
     */
    dataType?: string;
}

/** `[body, status, headers]`. */
export type HttpResponse = [body: unknown, status: number, headers: Record<string, string>];

/** What an HTTP request handler command must return. */
export interface HandlerHttpResponse {
    status?: number;
    headers?: Record<string, string>;
    body?: string;
}

/**
 * A `zedb` query: operator and value pairs, optionally followed by options,
 * e.g. `[">=", "a", "<=", "b", { limit: 10 }]`.
 */
export type DbQuery = unknown[]; // TODO(types): a tuple union of 2 or 4 operands plus options

export interface DbQueryOptions {
    limit?: number;
    direction?: IDBCursorDirection;
}

/* ------------------------------------------------------------- the modules */

/*
 * Each Host*Api is the object in `app/js/sandbox/zed/<name>.js`. Each
 * Zed*Module is what `require("zed/<name>")` returns in the worker. Unless a
 * member says otherwise, the extension side passes its arguments through
 * unchanged and resolves with what the host resolves.
 */

/** `zed/config`. Host service: `config` (and `editor` for the active session). */
export interface ZedConfigModule {
    /** The active session's mode preference wins over the global one. */
    getPreference(name: string): Promise<unknown>;
    /** Global preferences only, without mode overrides. */
    getPreferences(): Promise<Preferences>;
    /**
     * Writes to `/user.json`. `getPreference` shows the new value only after
     * the file watcher has reloaded the configuration (about 2 s). This and the
     * two methods below reject for the security preferences
     * (`allowRemoteScripts`, `autoUpdatePackages`, `zedremServer`).
     */
    setPreference(name: string, value: unknown): Promise<void>;
    getMode(name: string): Promise<ZedMode | undefined>;
    /** Resolves with the new value. */
    togglePreference(name: string): Promise<boolean>;
    /** Resolves with the new value. */
    incrementInteger(name: string, amount: number): Promise<number>;
    /** One top-level section of the merged configuration, e.g. "packages". */
    get<K extends keyof ExpandedConfiguration>(section: K): Promise<ExpandedConfiguration[K]>;
    /**
     * Reloads the configuration.
     */
    reload(): Promise<void>;
}

/** `zed/config_fs` in extensions, `zed/configfs` on the wire. Host service: `configfs`. */
export interface ZedConfigFsModule {
    listFiles(): Promise<FsPath[]>;
    /** Errors pass through raw (a number), unlike `zed/fs`. */
    readFile(path: FsPath, binary?: boolean): Promise<string | BinaryString>;
    writeFile(path: FsPath, content: string | BinaryString, binary?: boolean): Promise<void>;
    deleteFile(path: FsPath): Promise<void>;
}

/** `zed/db`, host methods. Host service: `db`. All reject "DB not available yet". */
export interface HostDbApi {
    /** Missing keys give `undefined` in the result. */
    getMany(store: string, keys: IDBValidKey[]): Promise<unknown[]>;
    /** Resolves with the stored keys. */
    putMany(store: string, objects: object[]): Promise<unknown[]>;
    deleteMany(store: string, keys: IDBValidKey[]): Promise<unknown[]>;
    getAll(store: string, options?: DbQueryOptions): Promise<unknown[]>;
    query(store: string, query: DbQuery): Promise<unknown[]>;
    queryIndex(store: string, index: string, query: DbQuery): Promise<unknown[]>;
}

/** `zed/db` as seen by extensions. */
export interface ZedDbModule extends HostDbApi {
    get(store: string, key: IDBValidKey): Promise<unknown>;
    put(store: string, object: object): Promise<unknown[]>;
    delete(store: string, key: IDBValidKey): Promise<unknown[]>;
    /** `String.fromCharCode(255)`, for building upper bounds. */
    readonly lastChar: string;
}

/** `zed/fs`. Host services: `fs`, `goto`, `eventbus`. No delete method exists. */
export interface ZedFsModule {
    /** Rejects with a string (`"404"`, or an error message). */
    readFile(path: FsPath, binary?: boolean): Promise<string | BinaryString>;
    /**
     * Also emits `newfilecreated`, even when overwriting. Rejects with a
     * string. Open sessions for the path see the change through their watcher.
     */
    writeFile(path: FsPath, content: string | BinaryString, binary?: boolean): Promise<void>;
    /**
     * The cached goto list, not a fresh listing: `gotoExclude` applies, and it
     * includes the built-in `zed::` documents.
     */
    listFiles(): Promise<FsPath[]>;
    /** The same, restricted to paths that some mode claims. */
    listFilesOfKnownFileTypes(): Promise<FsPath[]>;
    reloadFileList(): Promise<void>;
    /** True in the `config:` project. */
    isConfig(): Promise<boolean>;
    getCapabilities(): Promise<FsCapabilities>;
    /** Rejects `"not-supported"` without the `run` capability. */
    run(command: string[], stdin?: string): Promise<string>;
}

/** `zed/http`. Host: `jQuery.ajax`, `lib/http_cache`, `webservers`, `command`, `editor`. */
export interface ZedHttpModule {
    /** GET as text, cached for the life of the page. Rejects with the status. */
    fetchUrl(url: string): Promise<string>;
    /**
     * `dataType` is jQuery's, but only "text", "json" or "html" (or none);
     * scripts are never run. Rejects with the status number (0 for network
     * errors).
     */
    get(url: string, dataType?: string): Promise<HttpResponse>;
    post(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    put(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    del(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    /**
     * Serves local HTTP, running `handlerCommand` per request with
     * `info.request`; it returns a {@link HandlerHttpResponse}. Resolves with
     * the server URL. ALWAYS REJECTS on web. Refuses user-only commands.
     */
    startServer(id: string, handlerCommand: string): Promise<string>;
    stopServer(id: string): Promise<void>;
}

/** `zed/preview`. Host service: `preview`. */
export interface ZedPreviewModule {
    /**
     * With `open`, opens the preview split first. With `themed`, markup that has
     * no colours of its own is shown in those of the editor theme. Resolves
     * before rendering.
     */
    showPreview(html: string, open?: boolean, themed?: boolean): Promise<void>;
}

/**
 * `zed/session`. Host services: `session_manager`, `editor`, `sandboxes`,
 * `command`, `eventbus`.
 *
 * `path` names an open session; when it is empty or missing, the active one is
 * used. For a path that is not open, editing methods reject with a TypeError.
 */
export interface ZedSessionModule {
    getAllLines(path: FsPath): Promise<string[]>;
    getCursorIndex(path: FsPath): Promise<number>;
    getCursorPosition(path: FsPath): Promise<Position>;
    getCursorPositions(path: FsPath): Promise<Position[]>;
    getScrollPosition(path: FsPath): Promise<ScrollPosition>;
    getSelectionRange(path: FsPath): Promise<Range>;
    getSelectionText(path: FsPath): Promise<string>;
    getText(path: FsPath): Promise<string>;
    isInsertingSnippet(path: FsPath): Promise<boolean>;
    /**
     * Runs a command on that session in the active editor; `info` is merged
     * into its `info` (but cannot replace `scriptUrl` or `sandbox`). Failures
     * of script commands are logged and resolve `undefined`. Refuses user-only
     * commands.
     */
    callCommand(path: FsPath, command: string, info?: object): Promise<unknown>; // TODO(types): depends on the command
    /** Opens a file or `zed::` document (append `|write` for a writable one). */
    goto(path: FsPath): Promise<void>;
    /** Forgets the session and removes the path from the file list. Does not delete the file. */
    deleteSession(path: FsPath): Promise<void>;
    /** Replaces the previous annotations. */
    setAnnotations(path: FsPath, annotations: Annotation[]): Promise<void>;
    /** Replaces the whole document, keeping cursor and scroll position. */
    setText(path: FsPath, text: string): Promise<void>;
    insertAtCursor(path: FsPath, text: string): Promise<void>;
    insert(path: FsPath, position: Position, text: string): Promise<void>;
    append(path: FsPath, text: string): Promise<void>;
    /** The identifier characters immediately before the cursor. */
    getPreceedingIdentifier(path: FsPath): Promise<string>;
    removeInLine(path: FsPath, row: number, startColumn: number, endColumn: number): Promise<void>;
    /** Both rows inclusive. */
    removeLines(path: FsPath, firstRow: number, lastRow: number): Promise<void>;
    getTextRange(path: FsPath, start: Position, end: Position): Promise<string>;
    setCursorIndex(path: FsPath, index: number): Promise<void>;
    setCursorPosition(path: FsPath, position: Position): Promise<void>;
    setScrollPosition(path: FsPath, position: ScrollPosition): Promise<void>;
    /** Keeps the cursor where it was. */
    replaceRange(path: FsPath, range: Range, text: string): Promise<void>;
    getModeName(path: FsPath): Promise<string>;
    /** Shows `message` in the path bar for `length` ms. One timer is shared by all calls. */
    flashMessage(path: FsPath, message: string, length: number): Promise<void>;
}

/** `zed/symbol`. Host service: `symbol` (IndexedDB). */
export interface ZedSymbolModule {
    /** Replaces the symbols of `path`. Resolves before the write is done. */
    updateSymbols(path: FsPath, symbols: SymbolTag[]): Promise<void>;
    getSymbols(query?: SymbolQuery): Promise<SymbolRecord[]>;
}

/** `zed/ui`. Host service: `ui`. */
export interface ZedUiModule {
    /**
     * Resolves with the input text, `true` for OK when `inputText` is
     * `undefined`, or `undefined` for Cancel.
     */
    prompt(message: string, inputText?: string, width?: number, height?: number): Promise<string | true | undefined>;
    /** `message` is inserted as text into the editor page. */
    blockUI(message: string, withSpinner?: boolean): Promise<void>;
    unblockUI(): Promise<void>;
    /** Opens an http(s) URL in a new tab; other schemes reject. */
    openUrl(url: string): Promise<void>;
    /** Covers the editor with a sandboxed frame. http(s) URLs only. */
    showWebview(url: string): Promise<void>;
    hideWebview(): Promise<void>;
}

/** `zed/log`: a host module with no extension wrapper; nothing calls it. */
export interface HostLogApi {
    log(level: "log" | "warn" | "error" | "info", args: unknown): Promise<void>;
}

/** `zed/util`: pure helpers in the worker; no host side. */
export interface ZedUtilModule {
    /** One-based line number of a character offset. */
    indexToLine(text: string, index: number): number;
    indexToPos(text: string, index: number): Position;
}

/** `zed/loader`: loads modules for the worker's own loader. Not for extensions. */
export interface HostLoaderApi {
    /** The text of a configuration file, or of a script on the server that the command came from. */
    source(name: string): Promise<string>;
}

/** The host modules by file name under `sandbox/zed/`. */
export interface HostModules {
    config: ZedConfigModule;
    configfs: ZedConfigFsModule;
    db: HostDbApi;
    fs: ZedFsModule;
    http: ZedHttpModule;
    loader: HostLoaderApi;
    log: HostLogApi;
    preview: ZedPreviewModule;
    session: ZedSessionModule;
    symbol: ZedSymbolModule;
    ui: ZedUiModule;
}

/** The extension-side modules by `require` name. */
export interface ExtensionModules {
    "zed/config": ZedConfigModule;
    "zed/config_fs": ZedConfigFsModule;
    "zed/db": ZedDbModule;
    "zed/fs": ZedFsModule;
    "zed/http": ZedHttpModule;
    "zed/preview": ZedPreviewModule;
    "zed/session": ZedSessionModule;
    "zed/symbol": ZedSymbolModule;
    "zed/ui": ZedUiModule;
    "zed/util": ZedUtilModule;
}

