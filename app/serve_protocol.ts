/**
 * The messages between the editor, the server tab and the service worker of a
 * served project. See docs/static-server.md, section 3.
 *
 * Handshake. The server tab speaks first, to its opener, naming the editor's
 * origin as the only possible receiver, and sends a `MessagePort`. The editor
 * accepts it only from the window it opened, from the expected origin, with
 * this version, and once. Everything after that goes through the port.
 *
 * The editor must take everything on the project's host for hostile: served
 * scripts share the origin of the server tab and the worker. So nothing here is
 * trusted because of its type; the `parse...` functions check what arrives.
 */

/** Changed when the serving site and the editor stop understanding each other. */
export const SERVE_VERSION = 2;

/** Longest path that is asked for, as sent: still percent-encoded. */
export const MAX_PATH = 4096;

/** Server tab to editor window, once, with one `MessagePort`. */
export interface ServeReady {
    readonly type: "jzed-serve-ready";
    readonly version: number;
}

/** A request for one file. Worker to server tab to editor, with a port for the {@link ServeReply}s. */
export interface GetMessage {
    readonly type: "get";
    /** The path of the address, percent-encoded as it was, without query and fragment. */
    readonly path: string;
}

/** Server tab to editor, on the port. */
export type TabMessage =
    | { readonly type: "ping" }
    /** The user pressed Stop. */
    | { readonly type: "stop" }
    /** The tab is closed, loaded again, or goes to another page. */
    | { readonly type: "closing" }
    /** The user moved the switch "Reload the site when a file is saved". */
    | { readonly type: "reload"; readonly on: boolean }
    | GetMessage;

/** Editor to server tab, on the port. */
export type EditorMessage =
    /** `network`: whether served pages may reach other sites. `reload`: how the switch stands. */
    | { readonly type: "welcome"; readonly project: string; readonly network: boolean; readonly reload: boolean }
    /** Files were saved: the site tabs are to load again. */
    | { readonly type: "changed" }
    | { readonly type: "pong" }
    | { readonly type: "stopped" };

/** Server tab to its service worker: load the site tabs again. */
export interface ChangedMessage {
    readonly type: "changed";
}

/** Why there is no file. The worker's page has a sentence for each. */
export type Reason =
    | "not-found" | "permission" | "failed" | "busy"
    /** From the server tab: it has no editor to ask */
    | "no-editor";

/** On the reply port of a request: first `accepted`, at once, then one of the others. */
export type ServeReply =
    /** The editor has the request and works on it. */
    | { readonly type: "accepted" }
    /**
     * A `File` refers to the file on disk: the browser reads it as it goes out.
     * 404: the project's own page for that.
     */
    | {
        readonly type: "file"; readonly status: 200 | 404; readonly contentType: string;
        readonly network: boolean; readonly file: Blob;
    }
    /** `location` is a path on the same host. */
    | { readonly type: "moved"; readonly location: string }
    | { readonly type: "none"; readonly reason: Reason };

type Fields = Record<string, unknown>;

function fields(data: unknown): Fields {
    return typeof data === "object" && data !== null ? data as Fields : {};
}

/** The first message of a server tab, of any version, or `null` for anything else. */
export function parseReady(data: unknown): ServeReady | null {
    const { type, version } = fields(data);
    return type === "jzed-serve-ready" && typeof version === "number" ? { type, version } : null;
}

/** A message of the server tab on the port, or `null` for anything else. */
export function parseTabMessage(data: unknown): TabMessage | null {
    const { type, path, on } = fields(data);
    if (type === "reload") {
        return typeof on === "boolean" ? { type, on } : null;
    }
    if (type === "ping" || type === "stop" || type === "closing") {
        return { type };
    }
    return type === "get" && typeof path === "string" && path.startsWith("/") && path.length <= MAX_PATH ? { type, path } : null;
}

/** A message of the editor, or `null` for anything else. */
export function parseEditorMessage(data: unknown): EditorMessage | null {
    const { type, project, network, reload } = fields(data);
    if (type === "pong" || type === "stopped" || type === "changed") {
        return { type };
    }
    return type === "welcome" && typeof project === "string" && typeof network === "boolean" &&
        typeof reload === "boolean" ? { type, project, network, reload } : null;
}

const REASONS: readonly unknown[] = ["not-found", "permission", "failed", "busy", "no-editor"] satisfies Reason[];

/** An answer to a request, or `null` for anything else. */
export function parseReply(data: unknown): ServeReply | null {
    const { type, status, contentType, network, file, location, reason } = fields(data);
    switch (type) {
        case "accepted":
            return { type };
        case "file":
            return (status === 200 || status === 404) && typeof contentType === "string" &&
                typeof network === "boolean" && file instanceof Blob ? { type, status, contentType, network, file } : null;
        case "moved":
            // One slash: two would be the address of another host
            return typeof location === "string" && /^\/(?![/\\])/.test(location) ? { type, location } : null;
        case "none":
            return REASONS.includes(reason) ? { type, reason: reason as Reason } : null;
        default:
            return null;
    }
}
