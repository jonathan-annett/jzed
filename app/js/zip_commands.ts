/**
 * The commands for browser projects and zips, the sign of an open one, and tidying up
 * after an unpack that was interrupted. Small, as it is loaded with the editor.
 *
 * `userOnly`: no extension, handler or project configuration runs the commands or
 * takes their names.
 */
import type { ZedPlugin } from "../types/services";
import { browserProjectId, openedHasZip, zipsKept } from "./fs/zip_address.ts";
import { chooseAndOpenZip, forgetGithubToken, makeBrowserProject, openGithubRepository, setGithubToken } from "./fs/zip_choose.ts";
import { describeError, showNotice } from "./lib/notices.js";
import options from "./lib/options.js";

/** Long enough after the editor is on the screen for the start not to notice */
const TIDY_DELAY = 3_000;
let tidied = false;

const plugin: ZedPlugin<"command" | "eventbus" | "editor"> = (_, { command, eventbus }, register) => {
    const project = options.get("url") ?? "";
    command.define("Project:Open Zip File", {
        doc: "Open a zip file as a project. Its files are unpacked into the browser's private storage; the zip stays as it is.",
        exec: () => chooseAndOpenZip(),
        readOnly: true,
        userOnly: true
    });
    command.define("Project:New Browser Project", {
        doc: "Make a new project whose files are kept inside this browser, for this site. Asks for a name.",
        exec: () => makeBrowserProject(),
        readOnly: true,
        userOnly: true
    });
    command.define("Project:Open GitHub Repository", {
        doc: "Fetch the files of a repository on GitHub and make a browser project of them. Asks which one; a private one needs a token. Nothing is saved back to GitHub.",
        exec: () => openGithubRepository(),
        readOnly: true,
        userOnly: true
    });
    command.define("GitHub:Set Token", {
        doc: "Give jZed a fine-grained token of GitHub, for opening a private repository. It is kept in the memory of this tab only, and replaces one given before.",
        exec: () => setGithubToken(),
        readOnly: true,
        userOnly: true
    });
    command.define("GitHub:Forget Token", {
        doc: "Forget the token of GitHub that this tab holds. To make it useless, revoke it at GitHub.",
        exec: () => forgetGithubToken(),
        readOnly: true,
        userOnly: true
    });
    const isOpen = () => browserProjectId(options.get("url") ?? "") !== null;
    /** `more.available`: when it is offered. A key of the user's works in every browser project */
    const define = (name: string, doc: string, what: string, sentence: string, run: () => Promise<void>, more: { available?: () => boolean; internal?: true } = {}) =>
        command.define(name, {
            doc, available: isOpen, readOnly: true, userOnly: true, ...more,
            exec: () => isOpen() ? run().catch((error: unknown) => {
                console.error(sentence + ":", error);
                showNotice("zip:" + what, `${sentence} (${describeError(error)}).`);
            }) : undefined
        });
    const save = async () => (await import("./zip/save_dialog.ts")).saveZip();
    const convert = async () => (await import("./zip/convert_dialog.ts")).convertProject();
    define("Project:Save Zip", "Make this project into a zip again: over its zip file, as a new file, or as a download. Asks first.",
        "save", "This zip could not be saved", save, { available: () => isOpen() && openedHasZip() === true });
    define("Project:Download As Zip", "Make a zip file of this browser project, and save it on your disk.",
        "save", "This zip could not be saved", save, { available: () => isOpen() && openedHasZip() === false });
    const CONVERT = ["Copy the files of this browser project into a folder that you choose, and go on there.",
        "convert", "This project could not be converted", convert] as const;
    define("Project:Convert To Local Folder", ...CONVERT);
    // Its first name, which a user may have given a key
    define("Project:Convert Zip To Local Folder", ...CONVERT, { internal: true });
    command.define("Project:Toggle Read Only", {
        doc: "Make this browser project read only, or let it be changed again. While it is read only nothing in it is typed, saved, made, renamed or deleted.",
        available: isOpen, readOnly: true, userOnly: true,
        // A key of the user's may run it anywhere
        exec: () => isOpen() ? import("./zip/project.ts").then(async ({ toggleReadOnly, openedIsReadOnly }) => {
            if (await toggleReadOnly() === "done") {
                showNotice("zip:read-only", openedIsReadOnly() ? "This project is read only now. Run the command again, or use the project's sign, to change files." :
                    "This project can be changed again.", undefined, "info");
            }
        }).catch((error: unknown) => {
            console.error("Read only could not be switched:", error);
            showNotice("zip:read-only", `Read only could not be switched (${describeError(error)}).`);
        }) : showNotice("zip:read-only", "Only a browser project can be made read only, and this is not one. " +
            "It is switched in the sign of a project from a zip, from GitHub or made in the browser.")
    });
    eventbus.once("editorloaded", () => {
        if (browserProjectId(project)) {
            import("./zip/indicator.ts").then(({ showZipIndicator }) => showZipIndicator())
                .catch((error: unknown) => console.error("Could not show the state of the browser project:", error));
        }
        // The picker and the project opened from it are two editors on one page
        if (!tidied) {
            tidied = true;
            setTimeout(() => {
                if (zipsKept()) {
                    import("./zip/project.ts").then(({ tidyUp }) => tidyUp())
                        .catch((error: unknown) => console.warn("Could not tidy up the browser projects:", error));
                }
            }, TIDY_DELAY);
        }
    });
    register();
};
// "editor" is not used, but declares the event that is waited for
plugin.consumes = ["command", "eventbus", "editor"];
export default plugin;
