/**
 * A small stand-in for the editor, for the tests of the serving site and of what
 * goes over the network (`serve.spec.ts`, `serve_network.spec.ts`). It runs in
 * the browser, on the editor's origin and with its headers, and can do what the
 * editor would not: change a file in the middle of a request, for example. The
 * whole way through the real editor is in `serve_editor.spec.ts`.
 */
import { serveOriginOf, type Deployment } from "../app/deployment.ts";
import browserFs from "../app/js/fs/browser.js";
import { LocalFs } from "../app/js/fs/local.ts";
import { ProjectServer, type OpenDocument } from "../app/js/serve/project_server.ts";
import { serveOverPort } from "../app/js/serve/serve_port.ts";
import { CONTROL_PAGE } from "../app/serve_files.ts";
import { SERVE_VERSION } from "../app/serve_protocol.ts";
import type { FileSystemBackend } from "../app/types/fs";

const parameters = new URLSearchParams(location.search);
const label = parameters.get("label")!;
const network = parameters.get("network") !== "no";
const scratch = parameters.get("project") === "scratch";

function openScratch(): Promise<FileSystemBackend> {
    return new Promise((resolve, reject) => browserFs({ namespace: "scratch" } as never, {} as never,
        (error, services) => error ? reject(error) : resolve(services!.fs)));
}

async function openFolder(): Promise<LocalFs> {
    const root = await navigator.storage.getDirectory();
    return new LocalFs(await root.getDirectoryHandle(label, { create: true }), {
        state: { read: async () => undefined, write: async () => {} }
    });
}

const standIn = {
    fs: null as FileSystemBackend | null,
    documents: {} as Record<string, OpenDocument>,
    log: [] as string[],
    /** Handshakes that were accepted, and messages that were not */
    accepted: 0,
    strangers: 0,
    stops: 0,
    /** Do not answer the next so many files: they fail when read */
    spoil: 0,
    stop: () => {},
    async write(path: string, content: string | number[]) {
        const binary = typeof content !== "string";
        await standIn.fs!.writeFile(path, binary ? String.fromCharCode(...content) : content, binary);
    }
};
declare global {
    interface Window { standIn: typeof standIn }
}
window.standIn = standIn;

const ready = (scratch ? openScratch() : openFolder()).then((fs) => {
    standIn.fs = fs;
    document.title = "ready";
});

document.getElementById("start")!.addEventListener("click", () => {
    const port = location.port ? ":" + location.port : "";
    const deployment: Deployment = { editor: location.origin, sandbox: `http://sandbox.localhost${port}`, serveSuffix: `-static.localhost${port}` };
    const origin = serveOriginOf(deployment, label)!;
    // At once, or the browser takes it for a popup
    const tab = window.open(origin + CONTROL_PAGE, "jzed-serve-" + label);
    let done = false;
    window.addEventListener("message", (event) => {
        if (done || event.source !== tab || event.origin !== origin || event.data?.type !== "jzed-serve-ready" ||
            event.data.version !== SERVE_VERSION || !event.ports[0]) {
            standIn.strangers++;
            return;
        }
        done = true;
        standIn.accepted++;
        const channel = event.ports[0];
        void ready.then(() => {
            const fs = standIn.fs!;
            const server = new ProjectServer({
                fs: {
                    async openFile(path) {
                        const file = await fs.openFile!(path);
                        if (standIn.spoil > 0) {
                            standIn.spoil--;
                            // As when another program saves the file at this moment
                            await standIn.write(path, "changed meanwhile");
                        }
                        return file;
                    }
                },
                documents: () => standIn.documents,
                files: () => fs.listFiles(),
                network,
                log: (message) => standIn.log.push(message)
            });
            standIn.stop = serveOverPort(channel, server, { project: "My <b>project</b>", network, reload: { on: true }, onStop: () => standIn.stops++ });
        });
    });
});
