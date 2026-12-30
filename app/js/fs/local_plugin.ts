/** The `fs` plugin of a `local:<id>` project */
import type { LocalFsOptions } from "../../types/fs";
import type { ZedPlugin } from "../../types/services";
import { LocalFs, type Trouble } from "./local.ts";
import { folderId, folderState, recoveryOverflow } from "./local_folders.ts";
import { openLocalFolder } from "./local_gate.ts";
import { recoveryStore } from "./recovery.ts";
import { showNotice } from "../lib/notices.js";

const plugin: ZedPlugin<"history", "fs"> = (options, imports, register) => {
    const { url, title } = options as typeof options & LocalFsOptions;
    const id = folderId(url);
    if (!id) {
        register(new Error("Not a folder project: " + url));
        return;
    }
    void openLocalFolder(id, () => void imports.history.removeProject(url)).then((folder) => {
        const report = (trouble: Trouble) => {
            if (trouble === "truncated") {
                showNotice("local:truncated", "This folder is very large, so not every file is listed. A file that " +
                    "is not listed can still be opened by typing its whole path.");
            } else if (trouble === "disconnected") {
                showNotice("local:folder", "The folder " + folder.name + " can no longer be found. Changes are kept " +
                    "in the editor; keep this window open and put the folder back.");
            } else if (trouble === "permission") {
                showNotice("local:folder", "Access to " + folder.name + " has been withdrawn, so nothing can be saved.", {
                    label: "Allow access",
                    run: async () => {
                        const allowed = await fs.requestAccess();
                        // The button goes away: put the keyboard back
                        (window as { zed?: { getService(name: "editor"): { getActiveEditor(): { focus(): void } } } }).zed
                            ?.getService("editor")
                            .getActiveEditor()
                            .focus();
                        return allowed;
                    }
                });
            }
        };
        const fs = new LocalFs(folder.handle, {
            state: {
                read: () => folderState.read(id),
                write: (json) => folderState.write(id, json)
            },
            recovery: recoveryStore(localStorage, recoveryOverflow, id, crypto.randomUUID().slice(0, 8)),
            report
        });
        imports.history.pushProject(title || folder.name, url);
        register(null, { fs });
    });
};
plugin.consumes = ["history"];
plugin.provides = ["fs"];
export default plugin;
