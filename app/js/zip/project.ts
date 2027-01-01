/**
 * Browser projects as the editor uses them: the store of this browser, the
 * filesystem of the open project, and what is kept about a project elsewhere.
 * No `zed/*` call leads here: extension code gets the files of the open project
 * through its filesystem, as with any project, and nothing of the others.
 */
import { FsError } from "../fs/fs_error.ts";
import { recoveryStore } from "../fs/recovery.ts";
import { LocalFs, type Trouble } from "../fs/local.ts";
import { folderState, forgetDecisions, forgetEditing, recoveryOverflow } from "../fs/local_folders.ts";
import { projectDatabaseName } from "../fs/session_address.ts";
import { browserProjectGone, markZipsKept, projectAddresses, setOpenedHasZip, zipMarker } from "../fs/zip_address.ts";
import { plainLine } from "../lib/command_failure.ts";
import { showNotice } from "../lib/notices.js";
import { describeSource } from "./github_origin.ts";
import { READ_ONLY, ZipError } from "./errors.ts";
import { chooseReadme } from "./readme.ts";
import { forgetZipHandle } from "./handles.ts";
import { isLeftOut } from "./paths.ts";
import { isChanged, isReadOnly, ProjectStore, projectAddress, type ProjectRecord } from "./store.ts";

let store: Promise<ProjectStore> | null = null;

export function projectStore(): Promise<ProjectStore> {
    if (!store) {
        store = navigator.storage.getDirectory().then((storage) => ProjectStore.open(storage, navigator.locks));
        store.catch(() => store = null);
    }
    return store;
}

/** The name of a project or zip, which can be anything, on one line and cut short. Insert it as text */
export const projectTitle = (record: ProjectRecord) => plainLine(record.name, 80) || "Browser project";

/** What the user is told that this is. The words are for within a sentence */
export const kindOf = ({ hasZip }: ProjectRecord) => hasZip ? "zip project" : "browser project";

/** With a time that tells two projects of one name apart */
export const describeOpened = (record: ProjectRecord) => `${projectTitle(record)}, ${openedAt(record)}`;
const openedAt = ({ source, opened }: ProjectRecord) => (source.kind === "zip" ? "opened " : source.kind === "github" ? "fetched " : "made ") + new Date(opened).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "medium" });

/** Of a project that was fetched from GitHub: from where, which commit and when. Null for any other */
export const originOf = ({ source, opened }: ProjectRecord) => source.kind === "github" ? describeSource(source, opened) : null;

export const isGone = (error: unknown) => error instanceof ZipError && error.code === "unknown-project";

/** The project that this page has open */
export interface OpenedProject {
    record: ProjectRecord;
    /** Told when `record` is another */
    onChange: () => void;
    /** Its file system, once there is one */
    fs?: LocalFs;
}

/**
 * What the file system of a read-only project says that it does not do: the tree's menu, the commands for files
 * and the session manager ask this (`refuses` in `app/types/fs.ts`). The file system refuses by itself as well
 */
const REFUSALS = { write: READ_ONLY, rename: READ_ONLY, delete: READ_ONLY, edit: READ_ONLY } as const;

/**
 * Makes the file system and the open documents follow the record. Sharing a folder sets `refuses` too, and takes it
 * away at its end; browser projects are not shared (`shareRefusal`), so the two never meet.
 */
function followReadOnly({ record, fs }: OpenedProject): void {
    const on = isReadOnly(record);
    if (!fs || on === (fs.refuses?.edit !== undefined)) {
        return;
    }
    if (on) {
        fs.refuses = REFUSALS;
    } else {
        delete fs.refuses;
    }
    // The editor of this project, if it has started: at the start the session manager asks the file system itself
    if (typeof zed !== "undefined" && zed.getService("fs") === fs) {
        zed.getService("session_manager").refusalsChanged();
    }
}

let opened: OpenedProject | null = null;

function show(project: OpenedProject, record: ProjectRecord): void {
    project.record = record;
    setOpenedHasZip(record.hasZip);
    followReadOnly(project);
    project.onChange();
}

export const openedProject = () => opened;

/** Reads the record again: another tab may have changed the project */
export async function refreshOpened(): Promise<void> {
    if (opened) {
        const record = await (await projectStore()).get(opened.record.id);
        // One read before a change of this tab may arrive after it
        if (record.revision >= opened.record.revision) {
            show(opened, record);
        }
    }
}

/** What `setReadOnly` did. "unsaved": the project was not made read only, and the user has been told why. "none": no project is open */
export type ReadOnlyOutcome = "done" | "unsaved" | "none";

/**
 * Makes the open project read only, or lets it be changed again, at once and for the next time it is opened.
 *
 * Before it is made read only, typing stops and every open file with unsaved changes is saved. If one cannot be
 * saved, the project stays as it was, and typing works again: nothing typed is left where it would never be written.
 */
export async function setReadOnly(on: boolean): Promise<ReadOnlyOutcome> {
    const project = opened;
    if (!project?.fs) {
        return "none";
    }
    if (on === isReadOnly(project.record)) {
        return "done";
    }
    const sessions = zed.getService("session_manager");
    const { id } = project.record;
    if (!on) {
        show(project, await (await projectStore()).setReadOnly(id, false));
        return "done";
    }
    try {
        if (!await sessions.holdAndSave()) {
            showNotice("zip:read-only", "This project was not made read only: an open file has changes that could not be saved. " +
                "Look at the messages in the editor, save or reload that file, and try again.");
            return "unsaved";
        }
        show(project, await (await projectStore()).setReadOnly(id, true));
        return "done";
    } finally {
        // Whatever happened: the documents take typing if, and only if, the project is not read only now
        sessions.refusalsChanged();
    }
}

/** Whether the project that is open here is read only now */
export const openedIsReadOnly = () => opened !== null && isReadOnly(opened.record);

/** Switches between the two. Resolves to what was done */
export const toggleReadOnly = () => opened ? setReadOnly(!isReadOnly(opened.record)) : Promise.resolve<ReadOnlyOutcome>("none");

function report(trouble: Trouble): void {
    if (trouble === "truncated") {
        showNotice("zip:files", "This project is very large, so not every file is listed. A file that is not listed can " +
            "still be opened by typing its whole path.");
    } else if (trouble === "disconnected" || trouble === "permission") {
        showNotice("zip:files", "The files of this project can no longer be found in the browser's private storage, so " +
            "nothing can be saved. What is open stays in the editor as long as this window is open.");
    }
}

/** The address that is the project's own. Rejects with a `ZipError` if there is no such project */
export const ownAddress = async (id: string) => projectAddress(await (await projectStore()).get(id));

/** Rejects with a `ZipError` if the project cannot be opened */
export async function openStoredProject(id: string): Promise<{ fs: LocalFs; name: string }> {
    const zips = await projectStore();
    let record = await zips.get(id);
    const folder = await zips.folder(id);
    // The note that the project was never opened is taken out of the record here, before there is a file system
    // and so before anything counts as open: nothing writes the record by itself a moment after the start.
    // Whatever happens to the readme later, it is not tried a second time
    let first = false;
    if (record.firstOpening === true) {
        try {
            const taken = await zips.endFirstOpening(id);
            first = taken !== null;
            // Null: another tab was first, and the record is another by now
            record = taken ?? await zips.get(id);
        } catch (error) {
            // The project opens all the same, without its readme
            console.warn("Could not note that the browser project has been opened", String(error));
        }
    }
    markUnpacked(id);
    const current: OpenedProject = opened = { record, onChange() {} };
    show(current, record);
    const address = projectAddress(record);
    const fs = new LocalFs(folder, {
        state: {
            read: () => folderState.read(id),
            // Another tab may have removed the project: leave nothing behind
            write: async (json) => browserProjectGone(address) ? undefined : folderState.write(id, json)
        },
        recovery: recoveryStore(localStorage, recoveryOverflow, id, crypto.randomUUID().slice(0, 8)),
        report,
        // Before anything is read for a write, from what this tab knows
        readOnly: () => isReadOnly(current.record) ? READ_ONLY : null,
        async changing() {
            let changed: ProjectRecord;
            try {
                // From the record as it is in the storage now: the store refuses for a read-only project
                changed = await zips.markChanged(id);
            } catch (error) {
                if (error instanceof ZipError && error.code === "read-only") {
                    // Another tab has made it so. Not waited for, and not in the way of what is said
                    void refreshOpened().catch(() => {});
                    throw new FsError("read-only", "/", READ_ONLY, { cause: error });
                }
                throw error;
            }
            if (changed.revision > current.record.revision) {
                show(current, changed);
            }
        }
    });
    current.fs = fs;
    followReadOnly(current);
    if (first) {
        // Only reads: the record was settled above
        fs.firstOpening = async () => {
            delete fs.firstOpening;
            const names: string[] = [];
            for await (const entry of folder.values()) {
                if (entry.kind === "file" && !isLeftOut(entry.name)) {
                    names.push(entry.name);
                }
            }
            const readme = chooseReadme(names);
            return readme && { path: "/" + readme.name, preview: readme.preview };
        };
    }
    return { fs, name: projectTitle(record) };
}

/** Notes in localStorage that the project is there, for what cannot wait for the storage */
export function markUnpacked(id: string): void {
    markZipsKept(true);
    if (localStorage.getItem(zipMarker(id)) === null) {
        localStorage.setItem(zipMarker(id), "unpacked");
    }
}

/**
 * Deletes the project's files and record, and then everything else that this
 * browser keeps about it, but not its entry among the recent projects. If the
 * files cannot be deleted, nothing else is touched.
 */
export async function removeStoredProject(id: string): Promise<void> {
    const zips = await projectStore();
    await zips.delete(id);
    localStorage.removeItem(zipMarker(id));
    const addresses = projectAddresses(id);
    addresses.forEach(forgetDecisions);
    await forgetEditing(id);
    await forgetZipHandle(id);
    // The names in its files. Not waited for: another tab may have it open
    addresses.forEach((url) => indexedDB.deleteDatabase(projectDatabaseName(url)));
    if (await zips.isEmpty()) {
        markZipsKept(false);
    }
}

/** Takes the project off the recent ones */
export async function removeFromRecent(id: string): Promise<void> {
    for (const url of projectAddresses(id)) {
        await zed.getService("history").removeProject(url);
    }
}

/** All projects, for the picker. `note`: what it says behind the name */
export async function listProjects(): Promise<{ name: string; url: string; note: string }[]> {
    const records = await (await projectStore()).list();
    return records.map((record) => ({
        name: projectTitle(record), url: projectAddress(record),
        note: [
            record.source.kind === "zip" ? "from a zip" : record.source.kind === "github" ? describeSource(record.source, record.opened) : "browser project",
            ...record.hasZip && isChanged(record) ? ["changed, not saved to a zip"] : [],
            ...isReadOnly(record) ? ["read only"] : [],
            // What tells it from another one of the same name
            ...records.some((other) => other !== record && projectTitle(other) === projectTitle(record)) ? [openedAt(record)] : []
        ].join("; ")
    }));
}

/**
 * Goes to a project on this page, if none is open here. Otherwise it gets a new
 * tab: call this from a click or key press then.
 */
export async function goTo(record: ProjectRecord): Promise<void> {
    const title = projectTitle(record);
    const url = projectAddress(record);
    if (zed.getService("fs").isEmpty) {
        location.href = "editor.html?url=" + encodeURIComponent(url) + "&title=" + encodeURIComponent(title);
        // A dialog stays until the page is gone
        await new Promise(() => {});
    } else {
        zed.getService("background").openProject(title, url);
    }
}

/** Removes what an interrupted unpack has left */
export async function tidyUp(): Promise<void> {
    const zips = await projectStore();
    await zips.cleanUp();
    if (await zips.isEmpty()) {
        markZipsKept(false);
    }
}
