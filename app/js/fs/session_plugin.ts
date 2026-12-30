/** The `fs` plugin of an `aceedit:<id>` project. All but the question whether it may be opened is loaded late */
import type { ZedPlugin } from "../../types/services";
import { showGate } from "./local_gate.ts";
import { sessionProjectId, sessionsTurnedOn } from "./session_address.ts";

const plugin: ZedPlugin<"history" | "configfs", "fs"> = (options, imports, register) => {
    const url = String(options.url);
    const title = typeof options.title === "string" ? options.title : "";
    const id = sessionProjectId(url);
    if (!id) {
        register(new Error("Not a shared session"));
        return;
    }
    void sessionsTurnedOn(imports.configfs).then(async (on) => {
        if (!on) {
            // It stays among the recent projects, for when the preference is on again
            showGate("Shared sessions are turned off in the preferences, so this project cannot be opened.", [{
                label: "Back to projects",
                run: () => {
                    location.href = "editor.html";
                }
            }]);
            return;
        }
        const { openSessionProject } = await import("./session_project.ts");
        const { fs, title: name } = await openSessionProject(id, () => void imports.history.removeProject(url));
        imports.history.pushProject(title || name, url);
        register(null, { fs });
    }).catch((error: unknown) => register(error));
};
plugin.consumes = ["history", "configfs"];
plugin.provides = ["fs"];
export default plugin;
