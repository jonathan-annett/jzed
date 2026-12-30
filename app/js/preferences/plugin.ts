/** Defines the command that opens the preferences dialog, which is loaded only then. */
import type { ZedPlugin } from "../../types/services";
import { showCommandFailure } from "../lib/command_failure.ts";
import type { InitialView } from "./dialog.ts";

const NAME = "Configuration:Preferences";

/** The same dialog, narrowed to the themes. */
const THEMES = "Configuration:Preferences:Themes";

async function open(command: string, initial?: InitialView): Promise<void> {
    try {
        const { openPreferences } = await import("./dialog.ts");
        openPreferences(initial);
    } catch (error) {
        // For example, a new version of the editor has replaced the file
        console.error("Could not open the preferences:", error);
        showCommandFailure(command, "The dialog could not be loaded. Loading the page again may help.");
    }
}

const plugin: ZedPlugin<"command"> = (options, imports, register) => {
    imports.command.define(NAME, {
        doc: "Show and change your preferences.",
        exec: () => open(NAME),
        readOnly: true,
        // So no extension runs it, and no configuration defines another in its place
        userOnly: true,
        key: { mac: "Command-,", win: "Ctrl-," }
    });
    imports.command.define(THEMES, {
        doc: "Choose the themes of the editor and the window.",
        exec: () => open(THEMES, { filter: "theme", active: "editorTheme" }),
        readOnly: true,
        userOnly: true
    });
    register();
};
plugin.consumes = ["command"];
export default plugin;
