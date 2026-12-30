/**
 * The messages between the editor and its two frames on the sandbox origin.
 * Extension code never sees these: each of its workers has a port of its own,
 * whose messages are described in `app/types/sandbox.ts`.
 *
 * Handshake, for both frames. The frame has an opaque origin, so the editor
 * cannot name it as a target; the frame therefore speaks first, naming the
 * editor's origin as the only possible receiver, and sends a `MessagePort`.
 * The editor accepts it only from the window of its own frame. Everything
 * after that goes through the port.
 */

/** Changed when the frame and the editor stop understanding each other. */
export const PROTOCOL_VERSION = 1;

/** Frame to editor window, once, with one `MessagePort`. */
export interface FrameReady {
    readonly type: "jzed-sandbox-ready" | "jzed-preview-ready";
    readonly version: number;
}

/** Editor to sandbox frame. `start` carries the worker's port. */
export type FrameCommand =
    | { readonly type: "start"; readonly id: number; readonly name: string }
    | { readonly type: "stop"; readonly id: number };

/** Sandbox frame to editor: the worker could not be started. */
export interface FrameEvent {
    readonly type: "failed";
    readonly id: number;
    readonly message: string;
}

/** Editor to preview frame. */
export interface PreviewContent {
    readonly html: string;
    /**
     * The editor theme's colours, for markup that has none of its own. Without
     * them the page looks like any page in a browser.
     */
    readonly colors?: PreviewColors | null;
}

/** CSS colours, and whether the theme is a dark one. */
export interface PreviewColors {
    readonly dark: boolean;
    readonly background: string;
    readonly text: string;
    readonly muted: string;
    readonly link: string;
    readonly codeBackground: string;
    readonly border: string;
}

/** Preview frame to editor: the user clicked a link. */
export interface PreviewLink {
    readonly type: "link";
    readonly url: string;
}
