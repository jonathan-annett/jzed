/**
 * The server tab of a served project, like the terminal window in which a
 * server runs. It holds the port to the editor, passes the requests of the
 * service worker on to it, and keeps the worker registered. It never sees the
 * files: the editor answers the worker directly.
 *
 * Served pages share this page's origin and can do with it what they like. That
 * is why every check that matters is in the editor.
 */
import { editorOriginForServed } from "../deployment.ts";
import { SERVE_WORKER } from "../serve_files.ts";
import { parseEditorMessage, parseTabMessage, SERVE_VERSION, type ChangedMessage, type ServeReady, type ServeReply, type TabMessage } from "../serve_protocol.ts";

/** How often a visible server tab asks whether the editor is there, and whether the worker is. */
const CHECK_INTERVAL = 5_000;
/** Heard from the editor this recently, a request is passed on without asking first. */
const RECENT = 2_000;
/** How long a busy editor may take to answer a ping. Less than the worker waits for a request. */
const PONG_TIMEOUT = 8_000;
/** The same once it did not answer: every file of a page would wait. */
const LOST_TIMEOUT = 1_000;
/** How long the editor may take for its welcome. */
const WELCOME_TIMEOUT = 15_000;

type State = "starting" | "connected" | "lost" | "stopped" | "failed";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const openButton = element<HTMLButtonElement>("open");
const stopButton = element<HTMLButtonElement>("stop");
/** The switch for live reload. The editor holds its state; this only shows it. */
const reloadSwitch = element<HTMLInputElement>("reload");

let state: State = "starting";
let editor: MessagePort | null = null;
let lastHeard = 0;
/** Another server tab of this host got an editor, so perhaps this one has lost its own. */
let doubtful = false;
/** Between the server tabs of this host: each says when it has got an editor. */
const tabs = new BroadcastChannel("__jzed__:server-tabs");

function show(next: State, text: string): void {
    state = next;
    const status = element("status");
    status.dataset.state = next;
    // Not when it is the same: a screen reader would say it again
    if (status.textContent !== text) {
        status.textContent = text;
    }
    openButton.disabled = next !== "connected" && next !== "lost";
    stopButton.disabled = openButton.disabled;
    reloadSwitch.disabled = openButton.disabled;
}

/* ------------------------------------------------------------- the worker */

function activated(worker: ServiceWorker): Promise<void> {
    return new Promise((resolve, reject) => {
        const look = () => {
            if (worker.state === "activated") {
                resolve();
            } else if (worker.state === "redundant") {
                reject(new Error("The service worker could not be started"));
            }
        };
        worker.addEventListener("statechange", look);
        look();
    });
}

async function hasWorker(): Promise<boolean> {
    const registration = await navigator.serviceWorker.getRegistration("/");
    const worker = registration?.active;
    return registration?.scope === location.origin + "/" && worker?.scriptURL === location.origin + SERVE_WORKER &&
        worker.state === "activated";
}

async function register(): Promise<void> {
    const registration = await navigator.serviceWorker.register(SERVE_WORKER, { scope: "/", updateViaCache: "none" });
    // One from an earlier visit may be of an older build
    await registration.update().catch(() => {});
    const worker = registration.installing ?? registration.waiting ?? registration.active;
    if (!worker) {
        throw new Error("There is no service worker");
    }
    await activated(worker);
}

let registering: Promise<void> | null = null;

/**
 * Resolves once the worker answers for every page that is opened from then on.
 * Until then the site must not be opened: its requests would go to the host,
 * which would learn the paths of the project. Served pages can remove the worker
 * (many sites have such clean-up code), so this is looked at again and again.
 */
async function ensureWorker(): Promise<void> {
    if (!(await hasWorker())) {
        registering ??= register().finally(() => (registering = null));
        await registering;
    }
}

/** Has the worker load the site tabs again. */
async function reloadSite(): Promise<void> {
    await ensureWorker();
    const registration = await navigator.serviceWorker.getRegistration("/");
    const message: ChangedMessage = { type: "changed" };
    registration?.active?.postMessage(message);
}

/* ------------------------------------------------------------- the editor */

function send(message: TabMessage, transfer: Transferable[] = []): void {
    editor?.postMessage(message, transfer);
}

let pinging: Promise<boolean> | null = null;
let onPong = () => {};

/** Whether the editor answers. The end of a port cannot be noticed otherwise. */
function ping(): Promise<boolean> {
    pinging ??= new Promise<boolean>((resolve) => {
        const timer = setTimeout(resolve, state === "lost" || doubtful ? LOST_TIMEOUT : PONG_TIMEOUT, false);
        onPong = () => {
            clearTimeout(timer);
            resolve(true);
        };
        send({ type: "ping" });
    }).then((alive) => {
        pinging = null;
        if (alive) {
            doubtful = false;
        }
        if (!alive && state === "connected") {
            show("lost", "The editor does not answer. If you closed or reloaded it, run “Tools:Static Server:Start” there again.");
        }
        return alive;
    });
    return pinging;
}

function isServing(): boolean {
    return state === "connected" || state === "lost";
}

function onEditorMessage(event: MessageEvent): void {
    const message = parseEditorMessage(event.data);
    if (!message) {
        return;
    }
    lastHeard = Date.now();
    if (message.type === "welcome" && state === "starting") {
        document.title = message.project + " – jZed static server";
        element("project").textContent = message.project;
        element("address").textContent = location.origin + "/";
        element("network").textContent = message.network ?
            "Allowed: pages of this project can connect to other sites" :
            "Restricted: pages cannot load anything from other sites. This does not stop a page that is made to send something out";
        reloadSwitch.checked = message.reload;
        element("details").hidden = false;
        show("connected", "Serving");
        tabs.postMessage("connected");
    } else if (message.type === "pong") {
        onPong();
        if (state === "lost") {
            // Later than it was waited for, perhaps
            show("connected", "Serving");
        }
    } else if (message.type === "changed" && isServing()) {
        reloadSite().catch((error: unknown) => console.warn("Could not reload the site", error));
    } else if (message.type === "stopped") {
        stopped();
    }
}

function stopped(): void {
    editor?.close();
    editor = null;
    // The worker stays: without it, a site tab that is still open would ask the host for the project's files
    show("stopped", "Stopped. You can close this tab.");
}

/**
 * An editor that was closed or reloaded cannot find its server tab again: that
 * gave up its opener. Starting again makes a new one, and this one goes. With an
 * editor that answers (the project is open twice), it stays.
 */
tabs.onmessage = async () => {
    if (state === "starting") {
        return;
    }
    doubtful = true;
    if (!isServing() || !(await ping())) {
        editor?.close();
        editor = null;
        show("stopped", "This project is now served by another tab. You can close this one.");
        window.close();
    }
};

/** Passes a request of the worker on, or says at once that there is no editor. */
async function passOn(path: string, port: MessagePort): Promise<void> {
    if (isServing() && ((Date.now() - lastHeard < RECENT && !doubtful) || await ping()) && editor) {
        send({ type: "get", path }, [port]);
    } else {
        const reply: ServeReply = { type: "none", reason: "no-editor" };
        port.postMessage(reply);
    }
}

/* --------------------------------------------------------------- starting */

function check(): void {
    if (isServing()) {
        void ping();
        ensureWorker().catch((error: unknown) => console.warn("No service worker", error));
    }
}

async function start(): Promise<void> {
    const editorOrigin = editorOriginForServed(location.origin);
    // Needed for one message. Given up at once, whatever comes of that: afterwards no page in
    // this tab can send the editor's window to another address
    const opener = window.opener as Window | null;
    window.opener = null;
    if (!editorOrigin) {
        return show("failed", "Nothing can be served from this address.");
    }
    if (!opener) {
        return show("failed", "There is no connection to the editor. Run “Tools:Static Server:Start” there.");
    }
    if (!navigator.serviceWorker) {
        return show("failed", "This browser window does not allow service workers, which this needs. It may be a private window.");
    }
    navigator.serviceWorker.onmessage = (event: MessageEvent) => {
        const message = parseTabMessage(event.data);
        const port = event.ports[0];
        if (message?.type === "get" && port) {
            void passOn(message.path, port);
            // The page that asked may be about to remove the worker
            check();
        }
    };
    await ensureWorker();

    const channel = new MessageChannel();
    editor = channel.port1;
    editor.onmessage = onEditorMessage;
    const ready: ServeReady = { type: "jzed-serve-ready", version: SERVE_VERSION };
    opener.postMessage(ready, editorOrigin, [channel.port2]);
    setTimeout(() => {
        if (state === "starting") {
            show("failed", "The editor did not answer. Run “Tools:Static Server:Start” there again.");
        }
    }, WELCOME_TIMEOUT);
}

openButton.addEventListener("click", () => {
    ensureWorker().then(() => {
        window.open("/", "_blank", "noopener");
    }, (error: unknown) => {
        console.error(error);
        show("failed", "The service worker could not be started. Load this page again from the editor.");
    });
});
reloadSwitch.addEventListener("change", () => send({ type: "reload", on: reloadSwitch.checked }));
stopButton.addEventListener("click", () => {
    send({ type: "stop" });
    stopped();
});
window.addEventListener("pagehide", () => {
    if (isServing()) {
        // This page cannot find the editor again, even if it comes back from the back/forward cache
        send({ type: "closing" });
        stopped();
    }
});
setInterval(() => {
    if (!document.hidden) {
        check();
    }
}, CHECK_INTERVAL);
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
        check();
    }
});
start().catch((error: unknown) => {
    console.error(error);
    show("failed", "The service worker could not be started. The browser may not allow it for this address.");
});
