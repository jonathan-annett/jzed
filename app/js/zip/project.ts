/**
 * Browser projects as the editor uses them: the store of this browser, the
 * filesystem of the open project, and what is kept about a project elsewhere.
 * No `zed/*` call leads here: extension code gets the files of the open project
 * through its filesystem, as with any project, and nothing of the others.
 */
import { recoveryStore } from "../fs/recovery.ts";
import { LocalFs, type Trouble } from "../fs/local.ts";
import { folderState, forgetDecisions, forgetEditing, recoveryOverflow } from "../fs/local_folders.ts";
import { projectDatabaseName } from "../fs/session_address.ts";
import { browserProjectGone, markZipsKept, projectAddresses, setOpenedHasZip, zipMarker } from "../fs/zip_address.ts";
import { plainLine } from "../lib/command_failure.ts";
import { showNotice } from "../lib/notices.js";
import { describeSource } from "./github_origin.ts";
import { ZipError } from "./errors.ts";
import { forgetZipHandle } from "./handles.ts";
import { isChanged, ProjectStore, projectAddress, type ProjectRecord } from "./store.ts";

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
}

let opened: OpenedProject | null = null;

function show(project: OpenedProject, record: ProjectRecord): void {
    project.record = record;
    setOpenedHasZip(record.hasZip);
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
    const record = await zips.get(id);
    const folder = await zips.folder(id);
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
        async changing() {
            const changed = await zips.markChanged(id);
            if (changed.revision > current.record.revision) {
                show(current, changed);
            }
        }
    });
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
