/**
 * Opens the server tab and waits for its first message. Loaded with the editor:
 * the tab has to be opened at once, or the browser takes it for a popup, and
 * somebody has to listen from then on.
 *
 * Everything on the project's host is taken for hostile (docs/static-server.md,
 * section 4.3). A message counts only if it comes from the very window that was
 * opened here, from exactly the expected origin, and once. After that only the
 * port that came with it is used.
 */
import { CONTROL_PAGE } from "../../serve_files.ts";
import { parseReady, SERVE_VERSION } from "../../serve_protocol.ts";

/** How long the tab may take: on a slow line it first has to load, and to start its worker. */
const TIMEOUT = 60_000;
/** The end of a window makes no event in another one. */
const LOOK_INTERVAL = 500;

/** Why there is no connection. */
export type NoConnection = "closed" | "silent" | "version" | "given-up";

export interface ServerTab {
    /** For `closed` only: the page in it may be anybody's by now. */
    readonly window: Window;
    readonly connected: Promise<{ readonly port: MessagePort } | { readonly failed: NoConnection }>;
    giveUp(): void;
}

/** `null` if the browser did not allow the new tab. */
export function openServerTab(origin: string): ServerTab | null {
    // Not "noopener": this is the one window that may answer
    const tab = window.open(origin + CONTROL_PAGE, "_blank");
    if (!tab || tab.closed) {
        return null;
    }
    let giveUp = () => {};
    const connected: ServerTab["connected"] = new Promise((resolve) => {
        const finish = (result: { port: MessagePort } | { failed: NoConnection }) => {
            window.removeEventListener("message", onMessage);
            clearInterval(looking);
            clearTimeout(timer);
            resolve(result);
        };
        const onMessage = (event: MessageEvent) => {
            if (event.source !== tab || event.origin !== origin) {
                return;
            }
            const ready = parseReady(event.data);
            const port = event.ports[0];
            if (ready && port) {
                finish(ready.version === SERVE_VERSION ? { port } : { failed: "version" });
            }
        };
        const looking = setInterval(() => tab.closed && finish({ failed: "closed" }), LOOK_INTERVAL);
        const timer = setTimeout(() => finish({ failed: "silent" }), TIMEOUT);
        giveUp = () => finish({ failed: "given-up" });
        window.addEventListener("message", onMessage);
    });
    return { window: tab, connected, giveUp };
}
