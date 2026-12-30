/**
 * The editor's side of the hidden frame that runs extension code (see
 * `app/sandbox/frame.ts`). The frame is made when the first sandbox needs it
 * and shared by all of them.
 */
import { sandboxOriginFor } from "../../deployment.ts";
import { FRAME_PAGE } from "../../sandbox_files.ts";
import { markFirst } from "../lib/marks.ts";
import { PROTOCOL_VERSION, type FrameCommand, type FrameEvent, type FrameReady } from "../../sandbox_protocol.ts";

/** Why no extension code can run, in words for the user. */
export class SandboxUnavailable extends Error {}

/** How long the frame may take to load, on a slow connection. */
const TIMEOUT = 30_000;

/**
 * Loads `page` of the sandbox origin into `frame` and waits for the port that
 * the page sends. Only a message from this very frame counts, and only one
 * with an opaque origin: `sandbox="allow-scripts"` gives the page one, so
 * anything else is not our page.
 */
export function connectFrame(frame: HTMLIFrameElement, page: string, type: FrameReady["type"]): Promise<MessagePort> {
    const origin = sandboxOriginFor(location.origin);
    if (!origin) {
        return Promise.reject(new SandboxUnavailable(
            `no sandbox address is configured for ${location.origin} (see app/deployment.ts)`));
    }
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("allow", "");
    frame.referrerPolicy = "no-referrer";
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            window.removeEventListener("message", onMessage);
            reject(new SandboxUnavailable(`${origin} did not answer`));
        }, TIMEOUT);

        function onMessage(event: MessageEvent<Partial<FrameReady> | null>) {
            if (event.source !== frame.contentWindow || event.origin !== "null" || event.data?.type !== type) {
                return;
            }
            const port = event.ports[0];
            clearTimeout(timer);
            window.removeEventListener("message", onMessage);
            if (event.data.version === PROTOCOL_VERSION && port) {
                resolve(port);
            } else {
                reject(new SandboxUnavailable(`${origin} serves another version; reload this page`));
            }
        }
        window.addEventListener("message", onMessage);
        frame.src = origin + page;
    });
}

interface Link {
    readonly frame: HTMLIFrameElement;
    readonly port: Promise<MessagePort>;
}

let link: Link | null = null;
let lastId = 0;
const onFailure = new Map<number, (message: string) => void>();

function openLink(): Link {
    const frame = document.createElement("iframe");
    frame.id = "extension-sandbox";
    frame.hidden = true;
    frame.title = "Extension sandbox";
    const port = connectFrame(frame, FRAME_PAGE, "jzed-sandbox-ready").then((port) => {
        markFirst("sandbox-frame");
        port.onmessage = (event: MessageEvent<FrameEvent>) => {
            if (event.data?.type === "failed") {
                onFailure.get(event.data.id)?.(String(event.data.message));
            }
        };
        return port;
    });
    document.body.appendChild(frame);
    port.catch(() => {
        // The next command tries again
        if (link?.frame === frame) {
            link = null;
        }
        frame.remove();
    });
    return { frame, port };
}

/** Starts loading the frame, so that the first command need not wait for it. */
export function prepareFrame(): void {
    link ??= openLink();
    link.port.catch(() => {
        // Reported when a command needs it
    });
}

/** Ends all workers by removing the frame. A new one is made when needed. */
export function removeFrame(): void {
    link?.frame.remove();
    link = null;
    onFailure.clear();
}

/** A running worker. */
export interface WorkerHandle {
    /** The editor's end of the worker's own channel. Nothing arrives before `start()`. */
    readonly port: MessagePort;
    stop(): void;
}

/**
 * Starts a worker in the frame. `failed` is called if its scripts cannot be
 * loaded; also for later uncaught errors, which are no reason to stop it.
 */
export async function startWorker(name: string, failed: (message: string) => void): Promise<WorkerHandle> {
    link ??= openLink();
    const control = await link.port;
    const id = ++lastId;
    const channel = new MessageChannel();
    onFailure.set(id, failed);
    const start: FrameCommand = { type: "start", id, name };
    control.postMessage(start, [channel.port2]);
    return {
        port: channel.port1,
        stop() {
            onFailure.delete(id);
            channel.port1.close();
            const stop: FrameCommand = { type: "stop", id };
            control.postMessage(stop);
        }
    };
}
