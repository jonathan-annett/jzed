/**
 * The page behind the hidden frame that runs extension code. It is served from
 * the sandbox origin and has, through the frame's `sandbox` attribute, an
 * opaque origin of its own. It starts one worker for each sandbox the editor
 * asks for and hands it a port to the editor; it takes no part in the
 * conversation.
 */
import { editorOriginFor } from "../deployment.ts";
import { WORKER_SCRIPTS } from "../sandbox_files.ts";
import { PROTOCOL_VERSION, type FrameCommand, type FrameEvent, type FrameReady } from "../sandbox_protocol.ts";

const workers = new Map<number, Worker>();

/**
 * A page with an opaque origin cannot start a worker from an address, only
 * from a blob, which then imports the real scripts. The blob's worker inherits
 * this page's content security policy.
 */
function startWorker(name: string): Worker {
    const scripts = WORKER_SCRIPTS.map((path) => JSON.stringify(location.origin + path)).join(", ");
    const address = URL.createObjectURL(new Blob([`importScripts(${scripts});`], { type: "text/javascript" }));
    const worker = new Worker(address, { name });
    URL.revokeObjectURL(address);
    return worker;
}

function connect(editorOrigin: string): void {
    const channel = new MessageChannel();
    const editor = channel.port1;
    editor.onmessage = (event: MessageEvent<FrameCommand>) => {
        const command = event.data;
        workers.get(command.id)?.terminate();
        workers.delete(command.id);
        const port = event.ports[0];
        if (command.type !== "start" || !port) {
            return;
        }
        const worker = startWorker(command.name);
        worker.onerror = (error) => {
            const failed: FrameEvent = { type: "failed", id: command.id, message: error.message };
            editor.postMessage(failed);
        };
        workers.set(command.id, worker);
        worker.postMessage(null, [port]);
    };
    const ready: FrameReady = { type: "jzed-sandbox-ready", version: PROTOCOL_VERSION };
    parent.postMessage(ready, editorOrigin, [channel.port2]);
}

const editorOrigin = editorOriginFor(location.origin);
if (editorOrigin && parent !== window) {
    connect(editorOrigin);
}
