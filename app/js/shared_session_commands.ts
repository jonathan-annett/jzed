/**
 * The commands for shared sessions, and the start of the state indicator. They
 * show only while the user has turned the preference on; only the list of stored
 * sessions stays for as long as there are any, so that they can be forgotten.
 * Sharing the open folder from here has a preference of its own.
 *
 * Small, as it is loaded with the editor: each dialog is loaded when it opens.
 */
import type { ZedPlugin } from "../types/services";
import { SESSION_PREFERENCE, sessionProjectId, sessionsKept } from "./fs/session_address.ts";
import { EXTENSIONS_REFUSAL, hasOwnExtensions, heldSessionsKept, HOST_PREFERENCE, shareRefusal } from "./fs/session_host_rules.ts";
import { showCommandFailure } from "./lib/command_failure.ts";
import options from "./lib/options.js";

const plugin: ZedPlugin<"command" | "config" | "eventbus" | "background" | "editor"> = (_, { command, config, eventbus, background }, register) => {
    const on = () => config.getPreferenceSources(SESSION_PREFERENCE).user === true;
    const inSession = () => sessionProjectId(options.get("url") ?? "") !== null;
    // Another project than the one that is open gets a tab of its own
    const open = (title: string, url: string) => background.openProject(title, url);

    function define(name: string, doc: string, available: () => boolean, run: () => Promise<unknown>, refusal: () => string | null = () => null) {
        command.define(name, {
            doc, available, refusal, readOnly: true,
            // So no extension runs it, and no configuration defines another in its place
            userOnly: true,
            async exec() {
                if (!available()) {
                    showCommandFailure(name, "It is for shared sessions, which are turned off in the preferences or not used here.");
                    return;
                }
                try {
                    await run();
                } catch (error) {
                    // For example, a new version of the editor has replaced the file
                    console.error("Could not open a dialog for shared sessions:", error);
                    showCommandFailure(name, "The dialog could not be loaded. Loading the page again may help.");
                }
            }
        });
    }
    define("Session:Join a Shared Session", "Join a folder that another of your devices shares with aceedit.", on,
        async () => (await import("./fs/session_join_dialog.ts")).openJoinDialog({ open, ask: true }));
    define("Session:Shared Sessions", "Show the shared sessions that are stored in this browser, to open or forget them.",
        () => on() || sessionsKept() || heldSessionsKept(),
        async () => (await import("./fs/session_list_dialog.ts")).openSessionList({ open, mayOpen: on() }));
    define("Session:Get All Files", "Ask the computer that shares the folder for all its text files.", () => on() && inSession(),
        async () => (await import("./fs/session_indicator.ts")).getAllFiles());

    const project = options.get("url") ?? "";
    const mayHost = () => project !== "" && config.getPreferenceSources(HOST_PREFERENCE).user === true;
    /** For the menus, which cannot wait. The dialog asks the engine, which decides */
    let extensions = false;
    define("Session:Share This Folder", "Let other devices see and change the files of this folder.", mayHost,
        async () => (await import("./fs/session_host_dialog.ts")).openShareDialog(),
        () => shareRefusal(project) ?? (extensions ? EXTENSIONS_REFUSAL : null));
    eventbus.on("configchanged", () => {
        if (!mayHost() || shareRefusal(project) || !config.getProjectReport().trusted) {
            extensions = false;
            return;
        }
        const { JSON5 } = globalThis as unknown as { JSON5: { parse(text: string): unknown } };
        void (async () => hasOwnExtensions(JSON5.parse(await zed.getService("fs").readFile("/zedconfig.json"))))()
            // Without such a file there are none; whether one that cannot be read has any, the dialog says
            .then((some) => extensions = some, () => extensions = false);
    });

    if (inSession()) {
        eventbus.once("editorloaded", () => {
            import("./fs/session_indicator.ts").then(({ showIndicator }) => showIndicator())
                .catch((error: unknown) => console.error("Could not show the state of the session:", error));
        });
    }
    register();
};
// "editor" is not used, but declares the event that is waited for
plugin.consumes = ["command", "config", "eventbus", "background", "editor"];
export default plugin;
