/**
 * The service `session_projects`: joins and forgets shared sessions. The join
 * dialog (`fs/session_join_dialog.ts`) uses it, and so do tests, with
 * `zed.getService("session_projects")`. No `zed/*` call leads here, and nothing
 * is loaded or done unless the user has turned the preference on.
 */
import type { ZedPlugin } from "../types/services";
import { SESSION_PREFERENCE, sessionProjectId, sessionsTurnedOn } from "./fs/session_address.ts";

const plugin: ZedPlugin<"configfs" | "history", "session_projects"> = (options, imports, register) => {
    async function load() {
        if (!await sessionsTurnedOn(imports.configfs)) {
            throw new Error(`Shared sessions are turned off (preference ${SESSION_PREFERENCE})`);
        }
        return import("./fs/session_project.ts");
    }
    register(null, {
        session_projects: {
            pair: async (link, options) => (await load()).pair(link, options),
            async forget(url) {
                const id = sessionProjectId(url);
                if (!id) {
                    throw new Error("Not a shared session");
                }
                await (await load()).forget(id);
                await imports.history.removeProject(url);
            }
        }
    });
};
plugin.consumes = ["configfs", "history"];
plugin.provides = ["session_projects"];
export default plugin;
