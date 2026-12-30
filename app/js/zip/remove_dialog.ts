/** The question before a browser project is removed. Nothing removes one without it */
import { askQuestion } from "../fs/session_dialog.ts";
import { browserProjectId } from "../fs/zip_address.ts";
import { element } from "../lib/modal.ts";
import options from "../lib/options.js";
import { describeOpened, isGone, kindOf, removeStoredProject, projectStore } from "./project.ts";
import { isChanged } from "./store.ts";

/**
 * Asks, and removes the project after a yes. `removeEntry` takes it off the
 * recent projects. Resolves to whether it was removed. The project that is open
 * in this tab is left for the picker.
 */
export async function removeByUser(id: string, name: string, removeEntry: () => Promise<unknown>): Promise<boolean> {
    // What cannot be found out must not pass for "no changes"
    const record = await projectStore().then((store) => store.get(id)).catch((error: unknown) => isGone(error) ? null : undefined);
    const changed = record ? isChanged(record) : record === undefined;
    const isOpen = browserProjectId(options.get("url") ?? "") === id;
    const zip = !record || record.hasZip;
    const yes = await askQuestion({
        title: record ? `Remove this ${kindOf(record)}?` : "Remove this project?", confirm: "Remove", id: "zip-remove", danger: true,
        about: [
            element("p", { class: "name" }, record ? describeOpened(record) : name),
            element("p", {}, "Its files are deleted from the browser's private storage. This cannot be undone." + (!record?.hasZip ? "" :
                record.source.kind === "zip" ? " The zip file that you opened is not touched." : " Its zip file is not touched.")),
            ...changed ? [element("p", { class: "bad" }, zip ? "It has changes that are not saved to a zip. They will be lost." :
                record.saved === null ? "jZed knows of no copy of them on your disk. They will be lost." :
                    "It has changes that are not in the zip that you downloaded. They will be lost.")] : [],
            ...isOpen ? [element("p", {}, "The project is open in this tab. You are taken back to the project picker.")] : []
        ]
    });
    if (!yes) {
        return false;
    }
    await removeStoredProject(id);
    await removeEntry();
    if (isOpen) {
        location.href = "editor.html";
    }
    return true;
}
