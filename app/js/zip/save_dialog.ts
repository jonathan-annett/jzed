/**
 * "Save Zip" and, for a project that has none yet, "Download as Zip": the open
 * browser project is made into a zip, which goes to the file that is its zip, to a
 * new file, or to the browser's downloads. Each only
 * after a press of the user for it, and "saved" is said only of what was written
 * and read back.
 */
import { plainLine } from "../lib/command_failure.ts";
import { describeError } from "../lib/notices.js";
import { ZipError } from "./errors.ts";
import { rememberWritten, writtenStamp, zipHandle, type FileStamp } from "./handles.ts";
import { Cancelled, checkOf, counted, newProgress, startPhase } from "./progress.ts";
import { openedProject, refreshOpened, projectStore } from "./project.ts";
import { ZIP_LIMITS } from "./read.ts";
import { list, warning, WorkDialog } from "./work_dialog.ts";
import type { MadeZip } from "./write.ts";
import { NotAsWritten, sameStamp, stampOf, writeZipFile } from "./write_file.ts";

type SavePicker = (options: {
    id: string;
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

const NOT_KEPT = "The new zip does not keep everything of the old one:";
const LOSSES = [
    "folders without files",
    "the dates of the files",
    "the mark that a file can be run as a program",
    "the __MACOSX folder that a Mac adds"
];
const CLOSE = { answer: "close", label: "Close" } as const;
const CANCEL = { answer: "close", label: "Cancel" } as const;

/** A name for the zip that every disk and the browser's dialog accept */
export function zipFileName(name: string): string {
    const clean = plainLine(name.replace(/\.zip$/i, ""), 100).replace(/[\\/:*?"<>|~%]/g, "_").replace(/^[. ]+|[. ]+$/g, "");
    return (clean || "project") + ".zip";
}

/** Why the project could not be made into a zip */
export const makingFailed = (error: unknown) => error instanceof ZipError ?
    error.message.replace(/^The zip contains/, "The zip would contain") : describeError(error);

/** What the user has to know of a project that has grown past the limits, or null */
export function overLimits({ files, bytes }: Pick<MadeZip, "files" | "bytes">): string | null {
    return files <= ZIP_LIMITS.files && bytes <= ZIP_LIMITS.bytes ? null :
        `This project has ${files.toLocaleString("en")} files and ${Math.ceil(bytes / 1e6).toLocaleString("en")} MB. jZed opens zips of up to ` +
        `${ZIP_LIMITS.files.toLocaleString("en")} files and ${(ZIP_LIMITS.bytes / 1e6).toLocaleString("en")} MB, so jZed will not open this zip again. Other programs will.`;
}

/** Writes what is open and not yet saved into the private storage. False if that is not possible */
export const saveOpenFiles = () => zed.getService("session_manager").saveAll();
export const OPEN_FILES_NOT_SAVED = "Some open files could not be saved to the browser's private storage. Look at the messages in the editor first.";

/** Resolves when the dialog is closed */
export async function saveZip(): Promise<void> {
    if (!openedProject()) {
        return;
    }
    const dialog = new WorkDialog("Save the zip");
    try {
        await save(dialog);
    } finally {
        dialog.close();
    }
}

async function allowed(handle: FileSystemFileHandle, how: "queryPermission" | "requestPermission"): Promise<boolean> {
    try {
        return (await handle[how]?.({ mode: "readwrite" }) ?? "granted") === "granted";
    } catch (error) {
        console.warn("The browser did not say whether the zip can be written", describeError(error));
        return false;
    }
}

/** True if the file is as jZed wrote it. What cannot be found out does not count as that */
const isOurs = async (handle: FileSystemFileHandle, stamp: FileStamp | undefined) =>
    stamp !== undefined && await handle.getFile().then((file) => sameStamp(stampOf(file), stamp), () => false);

/**
 * Whether to write over the project's zip. The question is left out only if the
 * browser allows it already and the file is still as jZed has written it.
 */
async function mayOverwrite(dialog: WorkDialog, handle: FileSystemFileHandle, stamp: FileStamp | undefined): Promise<"overwrite" | "new" | "close"> {
    const name = plainLine(handle.name, 80);
    let may = await allowed(handle, "queryPermission");
    if (may && await isOurs(handle, stamp)) {
        return "overwrite";
    }
    for (let looked = may; ; looked = true) {
        const answer = await dialog.ask(`Overwrite ${name}?`, [
            ...!stamp ? [`The changed project replaces what is in ${name} on your disk.`] :
                looked ? [warning(`${name} has been changed or moved since jZed wrote it. What is in it now would be replaced.`)] :
                    [`jZed has written ${name} before. The browser wants to ask you again.`],
            NOT_KEPT, list(LOSSES),
            "The old file stays as it is until the new zip is complete. The browser may ask whether jZed may change the file."
        ], [
            { answer: "overwrite", label: "Overwrite the zip", careful: true },
            { answer: "new", label: "Save as a new file" },
            CANCEL
        ]);
        if (answer !== "overwrite" || may) {
            return answer;
        }
        may = await allowed(handle, "requestPermission");
        if (!may) {
            return dialog.ask(`${name} was not changed`, ["The browser does not allow jZed to write to this file, so your changes are not in it."],
                [{ answer: "new", label: "Save as a new file", focus: true }, CANCEL]);
        }
        // Only now can the file be looked at
        if (!stamp || await isOurs(handle, stamp)) {
            return "overwrite";
        }
    }
}

async function save(dialog: WorkDialog): Promise<void> {
    const { record: { id, name: recordName, hasZip } } = openedProject()!;
    const name = zipFileName(recordName);
    const failed = (reason: string) => dialog.ask(`${name} was not saved`, [reason], [CLOSE]);
    if (!await saveOpenFiles()) {
        await failed(OPEN_FILES_NOT_SAVED);
        return;
    }
    const known = !hasZip ? null : await zipHandle(id).catch((error: unknown) => void console.warn("Could not find the zip's handle", error));
    let target: FileSystemFileHandle | null = known ?? null;
    if (target) {
        const answer = await mayOverwrite(dialog, target, await writtenStamp(id).catch(() => undefined));
        if (answer === "close") {
            return;
        }
        target = answer === "new" ? null : target;
    }

    const progress = newProgress("zip");
    let made: MadeZip & { revision: number };
    try {
        const store = await projectStore();
        made = await dialog.work("Saving " + name, "Nothing is written to your disk before the zip is complete.", progress, async (cancelled) => {
            const made = await store.makeZip(id, (files) => counted(files, progress, "zip", checkOf(cancelled)));
            checkOf(cancelled)();
            return made;
        });
    } catch (error) {
        if (!(error instanceof Cancelled)) {
            console.error("Could not make the zip:", error);
            await failed(makingFailed(error));
        }
        return;
    }
    const tooLarge = overLimits(made);
    if (target) {
        if (tooLarge && await dialog.ask(`Overwrite ${plainLine(target.name, 80)} all the same?`, [warning(tooLarge)],
            [{ answer: "overwrite", label: "Overwrite the zip", careful: true }, CANCEL]) !== "overwrite") {
            return;
        }
        await write(dialog, id, target, made, false);
        return;
    }

    const { showSaveFilePicker } = window as { showSaveFilePicker?: SavePicker };
    // A press of its own: the zip took time to make, and the browser's dialog empties a file that is chosen in it at once
    while (await dialog.ask("The zip is ready", [
        `${name}, ${(made.zip.size / 1e6).toLocaleString("en", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB. It is not on your disk yet.`,
        ...tooLarge ? [warning(tooLarge)] : []
    ], [{ answer: "save", label: showSaveFilePicker ? "Choose where to save it\u2026" : "Download", focus: true }, CANCEL]) === "save") {
        if (!showSaveFilePicker) {
            await download(dialog, id, name, made, hasZip);
            return;
        }
        try {
            target = await showSaveFilePicker.call(window, {
                id: "jzed-zip", suggestedName: name, types: [{ description: "Zip file", accept: { "application/zip": [".zip"] } }]
            });
        } catch (error) {
            if ((error as Error).name === "AbortError") {
                // Nothing was chosen: the zip is still here
                continue;
            }
            console.error("Could not ask where to save the zip:", error);
            await failed(describeError(error));
            return;
        }
        await write(dialog, id, target, made, true);
        return;
    }
}

/** `chosen`: in the browser's dialog, just now */
async function write(dialog: WorkDialog, id: string, target: FileSystemFileHandle, made: MadeZip & { revision: number }, chosen: boolean): Promise<void> {
    const name = plainLine(target.name, 80);
    const progress = newProgress("write");
    let stamp: FileStamp;
    try {
        startPhase(progress, "write", 0);
        stamp = await dialog.work("Saving " + name, chosen ? "The project is not changed by this." : "The old file stays as it is until the new zip is complete.",
            progress, (cancelled) => writeZipFile(target, made.zip, cancelled));
    } catch (error) {
        const emptied = `Do not rely on ${name}: the browser may have left it empty.`;
        if (error instanceof Cancelled) {
            if (chosen) {
                await dialog.ask(`${name} was not saved`, [emptied], [CLOSE]);
            }
            return;
        }
        console.error("Could not write the zip:", error);
        await dialog.ask(`${name} was not saved`, error instanceof NotAsWritten ?
            [warning(`${name} was written, but what jZed read back from it is something else. Save the zip again, as a new file.`)] :
            [`The file could not be written (${describeError(error)}).`, chosen ? emptied : `${name} is as it was before.`], [CLOSE]);
        return;
    }
    const noted = await note(id, made, true);
    // Without it only the next save has to ask where to
    await rememberWritten(id, target, stamp).catch((error: unknown) => console.warn("Could not keep the zip's handle", error));
    await dialog.ask(`${name} is saved`, [
        "The zip was written to your disk, and read back to check it.",
        ...chosen ? [`From now on, \u201cSave Zip\u201d writes to ${name}.`] : [],
        ...noted ? [] : [NOT_NOTED]
    ], [CLOSE]);
}

const NOT_NOTED = "jZed could not note this in the browser's private storage, so the project still counts as changed.";

async function note(id: string, made: MadeZip & { revision: number }, toFile: boolean): Promise<boolean> {
    try {
        await (await projectStore()).recordSaved(id, made, toFile);
        await refreshOpened();
        return true;
    } catch (error) {
        console.error("Could not note that the zip was saved:", error);
        return false;
    }
}

/** How long the browser may take to begin with the download */
const DOWNLOAD_TIME = 60_000;

/** The browser does not tell what becomes of a download, so only the user can say that the zip is there */
async function download(dialog: WorkDialog, id: string, name: string, made: MadeZip & { revision: number }, hasZip: boolean): Promise<void> {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(made.zip);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), DOWNLOAD_TIME);
    const answer = await dialog.ask("Downloaded", [
        `${name} was given to the browser as a download. The browser does not tell jZed whether the file has arrived on your disk.`,
        "Look in your downloads. If it is there, say so: " + (hasZip ? "then the project no longer counts as changed." : "then jZed knows that you have a copy.")
    ], [{ answer: "arrived", label: "I have the file", careful: true }, CLOSE]);
    if (answer === "arrived" && !await note(id, made, false)) {
        await dialog.ask("Downloaded", [NOT_NOTED], [CLOSE]);
    }
}
