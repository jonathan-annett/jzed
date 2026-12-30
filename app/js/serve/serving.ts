/**
 * One project being served: from the server tab that was just opened to the end.
 * Loaded with the first Start.
 */
import { plainLine } from "../lib/command_failure.ts";
import { clearNotice, showNotice } from "../lib/notices.js";
import { ProjectServer } from "./project_server.ts";
import { ReloadOnSave } from "./reload.ts";
import { serveOverPort } from "./serve_port.ts";
import type { EditorMessage } from "../../serve_protocol.ts";
import type { NoConnection, ServerTab } from "./server_tab.ts";

/** The one notice of the static server, whatever it says. */
export const NOTICE = "static-server";
/** How often to look whether the server tab is still there. It says so itself, but not if it crashed. */
const LOOK_INTERVAL = 2_000;
const START = "\u201cTools:Static Server:Start\u201d";

export interface Target {
    readonly project: string;
    readonly origin: string;
    /** Whether the pages may reach other sites. */
    readonly network: boolean;
}

/** How serving ended: by the user, in the editor or in the server tab, or because the tab or this page went. */
type End = "stopped-here" | "stopped-there" | "tab-gone" | "page-gone" | "replaced";

interface Serving {
    readonly origin: string;
    /** Whether the site reloads on save. */
    readonly reload: ReloadOnSave;
    end(how: End): void;
}

let starting: ServerTab | null = null;
let current: Serving | null = null;

function say(text: string, action?: { label: string; run(): unknown }): void {
    // The button of a notice cannot be changed, so it is made again
    clearNotice(NOTICE);
    showNotice(NOTICE, text, action, "info");
}

function quoted(project: string): string {
    return `\u201c${plainLine(project, 100)}\u201d`;
}

/** The browser did not allow the server tab. `openAgain` runs from a click, which allows it. */
export function sayBlocked(openAgain: () => void): void {
    say("The browser blocked the server tab, so nothing is served yet. This button opens it.", {
        label: "Open server tab", run: openAgain
    });
}

const FAILED: Record<Exclude<NoConnection, "given-up">, string> = {
    "closed": "The server tab was closed before it was ready.",
    "silent": `The server tab did not answer. It may say why. Close it and run ${START} to try again.`,
    "version": "The server tab belongs to another version of the editor. Close it, load the editor again in a few minutes, " +
        `and run ${START}.`
};

/** Serves the project through `tab`. A server that is running goes on until the new tab has connected. */
export async function serveThrough(tab: ServerTab, target: Target): Promise<void> {
    starting?.giveUp();
    starting = tab;
    const name = quoted(target.project);
    say(`Starting to serve ${name}, in the tab that was opened.`);
    const result = await tab.connected;
    if ("failed" in result) {
        if (result.failed !== "given-up") {
            starting = null;
            // One that was running before still is
            say(FAILED[result.failed] + (current ? ` ${name} is still served by the tab before it.` : ` ${name} is not served.`));
        }
        return;
    }
    starting = null;
    // The switch stays as it was while the same project goes on being served
    const reload = new ReloadOnSave(() => result.port.postMessage({ type: "changed" } satisfies EditorMessage),
        current?.origin === target.origin ? current.reload.on : true);
    current?.end("replaced");

    const server = new ProjectServer({
        fs: zed.getService("fs"),
        documents: () => zed.getService("session_manager").getSessions(),
        // Not the listing of the file system: the editor would then no longer notice new files
        files: async () => zed.getService("goto").getFileCache().filter((path) => path.startsWith("/")),
        network: target.network,
        log: (message, error) => console.info("[Static server]", message, error ?? "")
    });
    const onPageHide = () => serving.end("page-gone");
    const looking = setInterval(() => tab.window.closed && serving.end("tab-gone"), LOOK_INTERVAL);
    let ended = false;
    const eventbus = zed.getService("eventbus");
    const onSaved = (session: { readonly filename: string }) => reload.changed(session.filename);
    const onChanged = (path: string) => reload.changed(path);
    eventbus.on("sessionsaved", onSaved);
    eventbus.on("newfilecreated", onChanged);
    eventbus.on("filedeleted", onChanged);
    eventbus.on("filechanged", onChanged);
    const serving: Serving = {
        origin: target.origin,
        reload,
        end(how) {
            if (ended) {
                return;
            }
            ended = true;
            current = null;
            clearInterval(looking);
            window.removeEventListener("pagehide", onPageHide);
            eventbus.removeListener("sessionsaved", onSaved);
            eventbus.removeListener("newfilecreated", onChanged);
            eventbus.removeListener("filedeleted", onChanged);
            eventbus.removeListener("filechanged", onChanged);
            reload.cancel();
            disconnect();
            if (how === "stopped-here") {
                say(`${name} is no longer served.`);
            } else if (how === "tab-gone") {
                say(`The server tab was closed, so ${name} is no longer served. Run ${START} to serve it again.`);
            } else {
                clearNotice(NOTICE);
            }
        }
    };
    const disconnect = serveOverPort(result.port, server, {
        project: target.project, network: target.network, reload,
        onStop: (why) => serving.end(why === "stop" ? "stopped-there" : "tab-gone")
    });
    // The server tab learns at once, and not only when it asks. A page that comes back from the
    // back/forward cache finds nothing being served
    window.addEventListener("pagehide", onPageHide);
    current = serving;
    say(`Serving ${name} at ${target.origin}/. ` + (target.network ? "" : "Most network access of its pages is blocked. ") +
        "Press \u201cOpen site\u201d in the server tab to see it. It works while the server tab and the editor are open." +
        (reload.on ? " The site reloads when a file is saved; a switch in the server tab turns that off." : ""), {
        label: "Stop", run: () => serving.end("replaced")
    });
}

/** The command. */
export function stop(): void {
    if (current) {
        current.end("stopped-here");
    } else if (starting) {
        starting.giveUp();
        starting = null;
        say("Not serving. The server tab can be closed.");
    } else {
        say("Nothing is being served from this tab.");
    }
}
