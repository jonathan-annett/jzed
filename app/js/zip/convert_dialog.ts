/**
 * "Convert to Local Folder": the files of the open browser project are copied into
 * a folder that the user chooses, checked there, and opened as an ordinary local
 * project. What the browser refuses to write there is left out and named. The
 * browser project itself is only read. It is removed at the end if the
 * user says so.
 */
import { canOpenFolders, forgetDecisions, knownFoldersAround, pickFolder, rememberFolder } from "../fs/local_folders.ts";
import { folderAddress } from "../fs/local_gate.ts";
import { plainLine } from "../lib/command_failure.ts";
import { describeError } from "../lib/notices.js";
import { isProjectTrusted } from "../lib/project_trust.js";
import { copyFailure, copyInto, lookInto, Refusals, splitFiles, type Copied, type Split } from "./copy_out.ts";
import { Cancelled, checkOf, newProgress } from "./progress.ts";
import { kindOf, openedProject, projectStore, projectTitle, removeFromRecent, removeStoredProject } from "./project.ts";
import { OPEN_FILES_NOT_SAVED, saveOpenFiles } from "./save_dialog.ts";
import { list, warning, WorkDialog } from "./work_dialog.ts";

const CLOSE = { answer: "close", label: "Close" } as const;
const CANCEL = { answer: "close", label: "Cancel" } as const;
const NAMES = 5;

const count = (number: number, what: string) => `${number.toLocaleString("en")} ${what}${number === 1 ? "" : "s"}`;
/** The first few, each on one line */
const some = (paths: readonly string[]) => [
    ...paths.slice(0, NAMES).map((path) => plainLine(path, 120)),
    ...paths.length > NAMES ? [`and ${(paths.length - NAMES).toLocaleString("en")} more`] : []
];

/** Resolves when the dialog is closed; the page may be on its way to the folder then */
export async function convertProject(): Promise<void> {
    if (!openedProject()) {
        return;
    }
    const dialog = new WorkDialog("Convert to a local folder");
    try {
        await convert(dialog);
    } finally {
        dialog.close();
    }
}

async function convert(dialog: WorkDialog): Promise<void> {
    const { record } = openedProject()!;
    const title = projectTitle(record);
    const kind = kindOf(record);
    const { hasZip } = record;
    const failed = (...reason: (Node | string)[]) => dialog.ask(`${title} was not converted`, reason, [CLOSE]);
    if (!canOpenFolders()) {
        await failed(`This browser cannot write into folders on your disk. ${hasZip ? "Save the zip" : "Download it as a zip"} instead, and unpack it with another program.`);
        return;
    }
    if (!await saveOpenFiles()) {
        await failed(OPEN_FILES_NOT_SAVED);
        return;
    }
    let split: Split;
    try {
        split = splitFiles(await (await projectStore()).files(record.id));
    } catch (error) {
        console.error("Could not look at the browser project:", error);
        await failed(copyFailure(error));
        return;
    }
    const { files, leftOut } = split;

    let folder: FileSystemDirectoryHandle | null = null;
    while (!folder) {
        if (await dialog.ask(`Convert ${title} to a local folder`, [
            `Choose a folder on your disk. ${count(files.length, "file")} will be copied into it, and jZed goes on with that folder.`,
            ...leftOut.length ? [
                "Not copied, because settings in it can make programs such as Git run other programs" + (hasZip ? ", and a zip can come from anyone:" : ":"), list(some(leftOut))
            ] : [],
            "Folders without files are not copied." + (hasZip ? " The zip file is not touched." : "")
        ], [{ answer: "choose", label: "Choose a folder\u2026", focus: true }, CANCEL]) !== "choose") {
            return;
        }
        try {
            folder = await pickFolder();
        } catch (error) {
            if ((error as Error).name !== "AbortError") {
                console.error("Could not open a folder:", error);
                await failed(`The folder could not be opened (${describeError(error)}).`);
                return;
            }
        }
    }

    const name = plainLine(folder.name, 80);
    const target = folder;
    const copied: Copied = { files: 0, replaced: 0 };
    const refusals = new Refusals(target);
    const notCopied = () => refusals.skipped.length ? ["Not copied:", list(refusals.skipped.map(({ path, files, why }) =>
        `${plainLine(path, 300)}${files === null ? "" : ` (a folder with ${count(files, "file")})`}: ${plainLine(why, 300)}`))] : [];
    try {
        const { empty, existing } = await lookInto(target, files, refusals);
        const trusted = (await knownFoldersAround(target)).filter((url) => isProjectTrusted(url));
        if (!empty && await dialog.ask(`${name} is not empty`, [
            ...existing.size ? [
                warning(`${count(existing.size, "file")} in it would be overwritten, which cannot be undone:`), list(some([...existing]))
            ] : ["No file in it would be overwritten. The files of the project are put beside what is there."],
            ...trusted.length ? ["You have trusted this folder, or one that it holds or is in, as a project. That ends, because files from " + (hasZip ? "a zip" : "another project") + " come into it."] : []
        ], [{ answer: "copy", label: existing.size ? `Overwrite ${count(existing.size, "file")}` : "Copy into this folder", careful: true }, CANCEL]) !== "copy") {
            return;
        }
        // Before the first file: a zedconfig.json of this project must never count as trusted
        trusted.forEach(forgetDecisions);
        const progress = newProgress("copy");
        await dialog.work(`Copying to ${name}`, `The ${kind} stays as it is.`, progress,
            (cancelled) => copyInto(target, files, existing, refusals, copied, progress, checkOf(cancelled)));
    } catch (error) {
        const done = copied.files === 0 ? `Nothing was copied into ${name}.` :
            `${count(copied.files, "file")} of ${files.length.toLocaleString("en")} had been copied into ${name} and ${copied.files === 1 ? "is" : "are"} still there` +
            (copied.replaced ? `; ${copied.replaced.toLocaleString("en")} of them replaced a file.` : ".");
        if (!(error instanceof Cancelled)) {
            console.error("Could not copy the browser project:", error);
        }
        await failed(...error instanceof Cancelled ? [] : [copyFailure(error)], done, ...notCopied(), `The ${kind} is as it was.`);
        return;
    }
    if (!copied.files && refusals.skipped.length) {
        await failed(`Nothing was copied into ${name}.`, ...notCopied(), `The ${kind} is as it was.`);
        return;
    }

    let address: string;
    try {
        address = folderAddress(await rememberFolder(target));
    } catch (error) {
        console.error("Could not remember the folder:", error);
        await failed(`${refusals.skipped.length ? count(copied.files, "file") + (copied.files === 1 ? " was" : " were") : "All files were"} copied into ${name}, but jZed could not open it as a project (${describeError(error)}). Try \u201cLocal Folder\u201d in the project picker.`,
            ...notCopied(), `The ${kind} is as it was.`);
        return;
    }
    const skipped = refusals.skipped.length > 0;
    if (await dialog.ask(skipped ? `${title} was converted, except for these` : `${title} is now in ${name}`, [
        ...notCopied(),
        `${count(copied.files, "file")}${skipped ? ` of ${files.length.toLocaleString("en")}` : ""} ${copied.files === 1 ? "was" : "were"} copied${skipped ? ` into ${name}` : ""}, ` +
            "and read back to check them. jZed now opens the folder.",
        `The ${kind} is still in the browser's private storage. Do you want to keep it there? ` +
            (leftOut.length || skipped ? `What was not copied is only there${hasZip ? " and, if it has not changed, in the zip file" : ""}. ` : "") +
            "Removing it cannot be undone."
    ], [
        { answer: "remove", label: `Remove the ${kind}`, careful: true },
        { answer: "close", label: `Keep the ${kind}` }
    ]) === "remove") {
        try {
            await removeStoredProject(record.id);
            await removeFromRecent(record.id);
        } catch (error) {
            console.error("Could not remove the browser project:", error);
            await dialog.ask(`The ${kind} was not removed`, [`It is still in the browser's private storage (${describeError(error)}).`], [CLOSE]);
        }
    }
    location.href = address;
    // The dialog stays until the page is gone
    await new Promise(() => {});
}
