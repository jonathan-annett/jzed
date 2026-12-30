/** "New Browser Project": asks for a name, makes the project with a file that says what it is, and opens it */
import { markZipsKept } from "../fs/zip_address.ts";
import { describeError } from "../lib/notices.js";
import { ZipError } from "./errors.ts";
import { askToKeep } from "./keep.ts";
import { projectNameError, README, readmeText } from "./new_project.ts";
import { goTo, markUnpacked, projectStore, projectTitle } from "./project.ts";
import type { ProjectRecord } from "./store.ts";
import { WorkDialog } from "./work_dialog.ts";

const TITLE = "New browser project";

/** Makes the project, or leaves nothing of it */
export async function makeProject(name: string): Promise<ProjectRecord> {
    const store = await projectStore();
    // Before anything is written, so that the next start tidies up if this is interrupted
    markZipsKept(true);
    try {
        const record = await store.createNamed([{ path: README, read: async () => new TextEncoder().encode(readmeText(name)) }], name);
        markUnpacked(record.id);
        return record;
    } catch (error) {
        if (await store.isEmpty().catch(() => false)) {
            markZipsKept(false);
        }
        throw error;
    }
}

/** Resolves when the dialog is closed; the page may be on its way to the project then */
export async function newProject(): Promise<void> {
    const dialog = new WorkDialog(TITLE);
    try {
        await create(dialog);
    } finally {
        dialog.close();
    }
}

async function create(dialog: WorkDialog): Promise<void> {
    let first = "";
    let record: ProjectRecord | null = null;
    while (!record) {
        try {
            const names = (await (await projectStore()).list()).map((project) => project.name);
            const name = await dialog.askText(TITLE, "Name", "Create",
                "The files are kept inside this browser, for this site, and not in a folder on your disk.", (text) => projectNameError(text, names), first);
            if (name === null) {
                return;
            }
            first = name;
            record = await makeProject(name);
        } catch (error) {
            // Another tab has just taken the name: then the question comes again, and says so
            if (!(error instanceof ZipError && error.code === "name")) {
                console.error("Could not make a browser project:", error);
                await dialog.ask("The project was not made", [error instanceof ZipError ? error.message : describeError(error)], [{ answer: "close", label: "Close" }]);
                return;
            }
        }
    }
    await askToKeep();
    if (zed.getService("fs").isEmpty || await dialog.ask(projectTitle(record),
        ["The project is made. A project is open in this tab, so the new one gets a tab of its own."],
        [{ answer: "open", label: "Open in a new tab", focus: true }, { answer: "close", label: "Not now" }]) === "open") {
        await goTo(record);
    }
}
