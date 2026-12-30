/** The `fs` plugin of a `browser:<id>` or `zip:<id>` project. All but its address is loaded late */
import type { ZedPlugin } from "../../types/services";
import { describeError } from "../lib/notices.js";
import { showGate } from "./local_gate.ts";
import { browserProjectId } from "./zip_address.ts";

const plugin: ZedPlugin<"history", "fs"> = (options, imports, register) => {
    const url = String(options.url);
    const title = typeof options.title === "string" ? options.title : "";
    const id = browserProjectId(url);
    if (!id) {
        register(new Error("Not a browser project: " + url));
        return;
    }
    const toPicker = () => {
        location.href = "editor.html";
    };
    void import("../zip/project.ts").then(async ({ openStoredProject, ownAddress, removeStoredProject, isGone }) => {
        try {
            const address = await ownAddress(id);
            if (address !== url) {
                // One address for each project, as its trust and more go by that. Nothing was read from it yet
                location.replace("editor.html?url=" + encodeURIComponent(address) + (title ? "&title=" + encodeURIComponent(title) : ""));
                return;
            }
            const { fs, name } = await openStoredProject(id);
            void imports.history.pushProject(title || name, url);
            register(null, { fs });
        } catch (error) {
            console.warn("Could not open the browser project", describeError(error));
            const gone = isGone(error);
            // Nothing is removed for any other reason: the files may be there
            showGate((error as Error).message + (gone ? " It was removed, or the data of this site was cleared in the browser." : ""), [
                ...gone ? [{
                    label: "Remove it from the list",
                    run: () => void removeStoredProject(id).then(() => imports.history.removeProject(url)).then(toPicker)
                }] : [{ label: "Try again", run: () => location.reload() }],
                { label: "Back to projects", run: toPicker }
            ]);
        }
    }).catch((error: unknown) => register(error));
};
plugin.consumes = ["history"];
plugin.provides = ["fs"];
export default plugin;
