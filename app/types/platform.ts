/**
 * The platform seam: services with one implementation per platform. These
 * interfaces describe the `*.web.js` files. A later Electron build should
 * implement the same interfaces; notes say where `legacy/` differs.
 *
 * Each `X.js` plugin statically imports `X.web.js`, so selecting another
 * implementation will need a build-time alias or a change to those files.
 */
import type { FileSystemBackend, FsPath } from "./fs";
import type { CommandSpec } from "./config";
import type { ZedSession } from "./ace";
import type { Principal } from "../js/sandbox/principal";

/** Window position and size in CSS pixels. */
export interface WindowBounds {
    width: number;
    height: number;
    top: number;
    left: number;
    isMaximized: boolean;
}

/** The `window` service (`window.web.js`): the current window or tab. */
export interface WindowService {
    /**
     * With `force`, or with no close handler, closes (on web: tries to close
     * and then navigates to the picker). Otherwise emits `windowclose` and
     * calls the handler, which is expected to save and call `close(true)`.
     */
    close(force?: boolean): void;
    setCloseHandler(handler: () => void): void;
    /** True when the system draws the title bar. */
    useNativeFrame(): boolean;
    /** Toggles full screen. */
    fullScreen(): void;
    /** No-op on web. */
    maximize(): void;
    /** No-op on web. */
    minimize(): void;
    /** No-op on web. */
    setBounds(bounds: WindowBounds): void;
    getBounds(): WindowBounds;
    addResizeListener(listener: () => void): void;
    focus(): void;
}

/*
 * The web implementation also installs a `beforeunload` handler that saves
 * dirty sessions through `session_manager`. An implementation for another
 * platform must protect unsaved edits in the same way.
 */

/**
 * The `windows` service (`windows.web.js`). Nothing in `app/js` consumes it;
 * on web it is a stub.
 */
export interface WindowsService {
    openProjects: Record<string, unknown>; // TODO(types): used by the Chrome background page only
    /** Always null on web. */
    getOpenWindow(): unknown; // TODO(types): a platform window handle
    setOpenWindow(): void;
    closeAll(): void;
}

/**
 * The `local_store` service: small settings that are not project files.
 * Values are stored as JSON.
 */
export interface LocalStoreService {
    set(key: string, value: unknown): Promise<void>;
    /** Resolves `undefined` for a missing key. */
    get(key: string): Promise<unknown>;
    delete(key: string): Promise<void>;
}

/** An entry in the recent projects list. */
export interface RecentProject {
    name: string;
    url: string;
}

/** The `history` service: recently opened projects. */
export interface HistoryService {
    /**
     * Moves or adds a project to the top. Returns at once; the write happens
     * at least half a second later, after the application has booted. An
     * existing entry keeps its name.
     */
    pushProject(name: string, url: string): void;
    renameProject(url: string, name: string): Promise<void>;
    removeProject(url: string): Promise<void>;
    lookupProjectByUrl(url: string): Promise<RecentProject | undefined>;
    getProjects(): Promise<RecentProject[]>;
    /** On web, the listener receives the DOM `storage` event. */
    addProjectChangeListener(listener: (event: Event) => void): void;
}

/** A window known to the background service. */
export interface OpenWindow {
    title: string;
    url: string;
}

/** State of the zedrem editor socket. Web returns an empty object. */
export interface SocketOptions {
    status?: string;
    userKey?: string;
    server?: string;
}

/** The `background` service: what outlives a single window. */
export interface BackgroundService {
    /** Legacy window services pass `(title, url, window)`; web ignores it. */
    registerWindow(title?: string, url?: string, windowHandle?: unknown): void; // TODO(types): platform window
    /** Opens a project in a new window; an empty `url` opens the picker. */
    openProject(title: string | null, url: string): void;
    /** Always empty on web. */
    getOpenWindows(): OpenWindow[];
    closeAllWindows(): void;
    getSocketOptions(): SocketOptions;
}

/**
 * The `configfs` service: the configuration files (shipped defaults with user
 * changes on top). It is a queueing proxy (`queuedFilesystem` in
 * `fs/util.js`) over a filesystem that opens later, so it has only these
 * members: no `getCapabilities`.
 */
export type ConfigFsService = Pick<
    FileSystemBackend,
    "listFiles" | "readFile" | "writeFile" | "deleteFile" | "getCacheTag" | "watchFile" | "unwatchFile"
> & {
    /** The queue's own flush, called once by the implementation. */
    resolve(fs: FileSystemBackend): void;
    /** The files in browser storage: the user's own, and replaced shipped ones. */
    listReplaced(): Promise<FsPath[]>;
    /** The shipped file, for a path that is known not to be in that list. */
    readShipped(path: FsPath): Promise<string>;
    /**
     * Legacy Chrome and node-webkit only: choose a configuration folder. Not
     * present on web; `open_ui` calls it only from entries web does not show.
     */
    storeLocalFolder?(): Promise<unknown>; // TODO(types)
};

/** An HTTP request as delivered to an extension's request handler. */
export interface HttpServerRequest {
    method: string;
    path: FsPath;
    headers: Record<string, string>;
    query: unknown; // TODO(types): shape depends on the legacy server implementation
    body: string;
}

/** The response object of the legacy web servers. */
export interface HttpServerResponse {
    status(code: number): void;
    set(name: string, value: string): void;
    send(body: string): void;
}

export type HttpRequestHandler = (request: HttpServerRequest, response: HttpServerResponse) => void;

/** A listening server (legacy platforms only). */
export interface HttpServer {
    readonly host: string;
    readonly port: number;
    start(): Promise<void>;
    stop(): void;
}

/**
 * The `webserver` service. A platform either sets `unsupported` to the reason
 * (web) or provides `HttpServer`.
 */
export interface WebServerService {
    unsupported?: string;
    HttpServer?: new (host: string, port: number, handler: HttpRequestHandler) => HttpServer;
}

/** One extension sandbox: a worker on the sandbox origin (`app/js/sandbox/host.ts`). */
export interface SandboxInstance {
    /** Whom its code acts for. */
    readonly principal: Principal;
    /** Set by the `sandboxes` service; idle sandboxes are destroyed. */
    lastUse?: number;
    /** A command is running. */
    readonly busy: boolean;
    /**
     * Runs a command script, starting the worker if needed. Rejects for a
     * script that is not allowed or cannot be loaded, and if the sandbox is
     * destroyed first. A rejection with a falsy value resolves instead.
     */
    execCommand(spec: CommandSpec, session: ZedSession, info?: object | null): Promise<unknown>; // TODO(types): depends on the command
    /** Ends the worker, discarding loaded code. Running commands reject. */
    destroy(reason?: string): void;
}

/** The `sandbox` service: the factory for sandboxes. */
export interface SandboxService {
    Sandbox: new (principal: Principal, name: string) => SandboxInstance;
    /** Starts loading the frame that all sandboxes share. */
    prepareFrame(): void;
    /** Removes it, ending every worker. */
    removeFrame(): void;
}
