/**
 * The service worker of a served project's host. It answers every request on
 * the host with a file that the editor hands out, and keeps nothing: the browser
 * may stop it at any time. The connection to the editor is held by the server
 * tab (`control.ts`), which it looks for each time.
 *
 * It must not call `clients.claim()`: see docs/static-server.md, 3.4.
 */
import { CONTROL_PAGE, MISSING_PAGE, SERVE_FILES, SERVE_FOLDER } from "../serve_files.ts";
import { MAX_PATH, parseReply, type ChangedMessage, type GetMessage, type ServeReply } from "../serve_protocol.ts";
import { fileResponse, movedResponse, reasonResponse } from "./answers.ts";

/** What is used here of the types that TypeScript has only in its "webworker" library, or not at all. */
interface InstallEvent {
    waitUntil(work: Promise<unknown>): void;
    /** Static routing: Chrome 123. Other browsers go without. */
    addRoutes?(rules: { condition: object; source: "fetch-event" }): Promise<void>;
}
interface MessageFromPage {
    readonly source: { readonly url?: string } | null;
    readonly data: unknown;
    waitUntil(work: Promise<unknown>): void;
}
interface WorkerScope {
    readonly location: Location;
    readonly clients: {
        matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<readonly WindowClient[]>;
    };
    skipWaiting(): Promise<void>;
    addEventListener(type: "install", listener: (event: InstallEvent) => void): void;
    addEventListener(type: "message", listener: (event: MessageFromPage) => void): void;
    addEventListener(type: "fetch", listener: (event: { readonly request: Request; respondWith(response: Promise<Response>): void }) => void): void;
}
interface WindowClient {
    readonly url: string;
    readonly frameType: "auxiliary" | "top-level" | "nested" | "none";
    navigate(url: string): Promise<unknown>;
    postMessage(message: GetMessage, transfer: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

/** How long the editor may take to say that it has a request. */
const ACCEPT_TIMEOUT = 10_000;
/** How long it may then take for the answer: other requests may be before it. */
const ANSWER_TIMEOUT = 60_000;

type Answer = Exclude<ServeReply, { type: "accepted" }>;
const NO_EDITOR: Answer = { type: "none", reason: "no-editor" };

function askTab(tab: WindowClient, path: string): Promise<Answer> {
    return new Promise((resolve) => {
        const { port1, port2 } = new MessageChannel();
        const finish = (answer: Answer) => {
            clearTimeout(timer);
            port1.close();
            resolve(answer);
        };
        let timer = setTimeout(finish, ACCEPT_TIMEOUT, NO_EDITOR);
        port1.onmessage = (event) => {
            const reply = parseReply(event.data);
            if (reply?.type === "accepted") {
                clearTimeout(timer);
                timer = setTimeout(finish, ANSWER_TIMEOUT, { type: "none", reason: "failed" });
            } else {
                finish(reply ?? { type: "none", reason: "failed" });
            }
        };
        tab.postMessage({ type: "get", path }, [port2]);
    });
}

/** Asks each server tab of this host in turn, until one has an editor. */
async function ask(path: string): Promise<Answer> {
    const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const tab of windows.filter((client) => new URL(client.url).pathname === CONTROL_PAGE)) {
        const answer = await askTab(tab, path);
        if (answer.type !== "none" || answer.reason !== "no-editor") {
            return answer;
        }
    }
    return NO_EDITOR;
}

/** A `File` whose file has changed since the editor opened it can no longer be read. */
async function isReadable(file: Blob): Promise<boolean> {
    try {
        await file.slice(0, 1).arrayBuffer();
        return true;
    } catch {
        return false;
    }
}

async function answer(request: Request, url: URL): Promise<Response> {
    const { method } = request;
    if (method !== "GET" && method !== "HEAD") {
        return reasonResponse("method");
    }
    if (url.pathname.length > MAX_PATH || url.pathname.split("/")[1] === SERVE_FOLDER) {
        return reasonResponse("not-found", method);
    }
    let reply = await ask(url.pathname);
    if (reply.type === "file" && !(await isReadable(reply.file))) {
        // Once more: the next one is of the file as it is now
        reply = await ask(url.pathname);
        if (reply.type === "file" && !(await isReadable(reply.file))) {
            reply = { type: "none", reason: "failed" };
        }
    }
    switch (reply.type) {
        case "file":
            return fileResponse(reply, request);
        case "moved":
            return movedResponse(reply.location, url.search);
        default:
            return reasonResponse(reply.reason, method);
    }
}

scope.addEventListener("install", (event) => {
    event.waitUntil(scope.skipWaiting());
    // While it starts a worker, Chrome sends the page's address to the network as
    // well, to save time ("auto preload"). Then the host would learn the paths of
    // the project. A rule that names the fetch event as the only source stops that
    event.waitUntil(event.addRoutes?.({ condition: { urlPattern: { pathname: "/*" } }, source: "fetch-event" }) ?? Promise.resolve());
});

/**
 * Loads the site tabs again, for live reload. Nothing is added to the pages: the
 * browser lets a worker send the pages that it controls to an address, here the
 * one that each was loaded from. A page that this worker does not control (after
 * a hard reload) is left alone, and frames come back with their page.
 */
async function reloadSite(): Promise<void> {
    const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: false });
    await Promise.all(windows
        .filter((client) => client.frameType !== "nested" && !new URL(client.url).pathname.startsWith(`/${SERVE_FOLDER}/`))
        // One that is just going elsewhere cannot be sent anywhere
        .map((client) => client.navigate(client.url).catch(() => {})));
}

// From the server tab only. A served page could open one and script it, as they
// share an origin, and so reload its own project's tabs: no more than it can anyway
scope.addEventListener("message", (event) => {
    const from = event.source?.url;
    if (from && new URL(from).pathname === CONTROL_PAGE && (event.data as Partial<ChangedMessage> | null)?.type === "changed") {
        event.waitUntil(reloadSite());
    }
});

scope.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    // Other sites, and our own files, are left to the browser
    if (url.origin !== scope.location.origin || (SERVE_FILES.has(url.pathname) && url.pathname !== MISSING_PAGE)) {
        return;
    }
    event.respondWith(answer(event.request, url).catch((error: unknown) => {
        console.error("Could not answer", error);
        return reasonResponse("failed");
    }));
});
