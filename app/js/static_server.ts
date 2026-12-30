/**
 * The commands of the static server, which shows the project as a web site at an
 * address of its own: docs/static-server.md. Only what has to happen at
 * once is here; the server itself is loaded with the first Start.
 *
 * `userOnly`: no extension, handler or project configuration runs them or takes
 * their names.
 */
import type { ZedPlugin } from "../types/services";
import options from "./lib/options.js";
import { showNotice } from "./lib/notices.js";
import { canBeTrusted, isProjectTrusted } from "./lib/project_trust.js";
import { openServerTab } from "./serve/server_tab.ts";
import { isServable, servedOriginFor } from "./serve/target.ts";

const NOTICE = "command";

/** Why this project cannot be served, or `null`. */
export function refusal(url: string): string | null {
    if (url.startsWith("config:")) {
        return "The configuration cannot be served: it holds your settings and the data of extensions.";
    }
    if (url.startsWith("manual:")) {
        return "The manual cannot be served. Open a project of your own to serve it.";
    }
    if (!isServable(url)) {
        return "This project cannot be served. Folders on this device, browser projects (also those from a zip) and the scratch project can.";
    }
    if (!navigator.serviceWorker) {
        return "This browser window cannot serve a project, because it has no service workers. " +
            "Chrome and Edge have them; in other browsers it may be because the window is private.";
    }
    return null;
}

function openAndServe(project: string, origin: string, network: boolean): void {
    // Before anything that takes time: the browser allows a new tab only right after a click or key press
    const tab = openServerTab(origin);
    import("./serve/serving.ts").then(({ sayBlocked, serveThrough }) => tab ?
        serveThrough(tab, { project, origin, network }) :
        sayBlocked(() => openAndServe(project, origin, network))
    ).catch((error: unknown) => {
        tab?.giveUp();
        couldNotStart(error);
    });
}

function couldNotStart(error: unknown): void {
    // For example, a new version of the editor has replaced the file
    console.error("Could not start the static server:", error);
    showNotice(NOTICE, "The static server could not be started. Loading the page again may help.");
}

/** `askToTrust`: asks whether to trust the project, and if so loads the editor again. */
async function start(askToTrust: () => void): Promise<void> {
    const url = options.get("url") ?? "";
    const refused = refusal(url);
    if (refused) {
        return showNotice(NOTICE, refused);
    }
    const origin = servedOriginFor(url);
    if (!origin) {
        return showNotice(NOTICE, "Projects can be served only from the editor's own address, and this is another one.");
    }
    const project = options.get("title") || "Project";
    if (isProjectTrusted(url)) {
        return openAndServe(project, origin, true);
    }
    const { askToServe } = await import("./serve/question.ts");
    const answer = await askToServe(project, canBeTrusted(url));
    if (answer === "trust") {
        askToTrust();
    } else if (answer) {
        openAndServe(project, origin, answer.network);
    }
}

const plugin: ZedPlugin<"command"> = (_options, imports, register) => {
    const { command } = imports;
    function askToTrust(): void {
        const edit = zed.getService("editor").getActiveEditor();
        command.exec("Project:Trust", edit, edit.getSession());
    }
    command.define("Tools:Static Server:Start", {
        doc: "Show this project as a web site, in this browser, at an address of its own.",
        exec: () => start(askToTrust).catch(couldNotStart),
        readOnly: true,
        userOnly: true
    });
    command.define("Tools:Static Server:Stop", {
        doc: "Stop serving this project.",
        exec: () => import("./serve/serving.ts").then(({ stop }) => stop()).catch(couldNotStart),
        readOnly: true,
        userOnly: true
    });
    register();
};
plugin.consumes = ["command"];
export default plugin;
