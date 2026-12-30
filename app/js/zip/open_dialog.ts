/**
 * Opening a zip: the dialog that shows how far unpacking is, with a Cancel that
 * leaves nothing behind, and says why a zip is refused.
 *
 * Names in the sentences come from the zip. They are inserted as text only.
 */
import { browserProjectId, markZipsKept } from "../fs/zip_address.ts";
import type { GivenZip } from "../fs/zip_choose.ts";
import { plainLine } from "../lib/command_failure.ts";
import { element } from "../lib/modal.ts";
import { describeError } from "../lib/notices.js";
import options from "../lib/options.js";
import { contentsHash } from "./contents_hash.ts";
import { ZipError } from "./errors.ts";
import { rememberZipHandle } from "./handles.ts";
import { askToKeep, checkRoom } from "./keep.ts";
import { Cancelled, checkOf, counted, newProgress, type Progress } from "./progress.ts";
import { describeOpened, goTo, markUnpacked, projectStore } from "./project.ts";
import { openZip } from "./read.ts";
import { holdsContents, type ProjectRecord } from "./store.ts";
import { WorkDialog } from "./work_dialog.ts";

export { Cancelled, describeProgress } from "./progress.ts";

/**
 * Unpacks the zip into a new project, or finds the one that was made from a zip
 * with the same contents: `differs` if that one has other contents by now.
 * `again`: a new one all the same. Rejects with `Cancelled` soon after `cancelled()` is
 * true, and then, as after any other failure, nothing new is in the store.
 */
export async function unpackZip(zip: GivenZip, progress: Progress, cancelled: () => boolean, again = false):
Promise<{ record: ProjectRecord; known: boolean; differs?: boolean }> {
    const check = checkOf(cancelled);
    try {
        const files = await openZip(zip.file);
        check();
        const store = await projectStore();
        // The hash takes a pass of its own through the zip
        if (!again && (await store.list()).length) {
            const hash = await contentsHash(counted(files, progress, "compare", check));
            const known = await store.findByHash(hash);
            check();
            if (known) {
                return { record: known, known: true, differs: !holdsContents(known, hash) };
            }
        }
        // Before anything is written, so that the next start tidies up if this is interrupted
        await checkRoom(files.reduce((sum, { size }) => sum + size, 0));
        markZipsKept(true);
        const answered = askToKeep();
        const record = await store.create(counted(files, progress, "unpack", check), zip.file.name, { kind: "zip", name: zip.file.name });
        if (cancelled()) {
            await store.delete(record.id);
            throw new Cancelled();
        }
        markUnpacked(record.id);
        await answered;
        return { record, known: false };
    } catch (error) {
        const store = await projectStore().catch(() => null);
        if (await store?.isEmpty().catch(() => false)) {
            markZipsKept(false);
        }
        throw cancelled() ? new Cancelled() : error;
    }
}

const alreadyThere = ({ source }: ProjectRecord) => (source.kind === "zip" ? "A project from this zip is already unpacked in this browser." :
    "This zip was made from a browser project that is still here.") + " It has been changed since: those changes are in the " +
    "project and not in this zip. If you open the zip again, both projects are kept.";
const alreadyHere = ({ source }: ProjectRecord) => source.kind === "zip" ?
    "This zip is already unpacked in this browser, so jZed opens that project and does not unpack it again." :
    "This browser has a project with the same files as this zip, so jZed opens that project and does not unpack the zip.";

/**
 * Opens the zip as a project: from the picker on this page, over an open project
 * in a new tab, for which the browser wants a press of its own. Resolves when the dialog is closed.
 */
export async function openZipFile(zip: GivenZip): Promise<void> {
    const dialog = new WorkDialog("Open a zip file");
    try {
        await open(zip, dialog);
    } finally {
        dialog.close();
    }
}

async function open(zip: GivenZip, dialog: WorkDialog): Promise<void> {
    const name = plainLine(zip.file.name, 80);
    const unpack = async (again: boolean) => {
        const progress = newProgress("read");
        const found = await dialog.work("Opening " + name, "The files go into the browser's private storage on this computer. The zip stays as it is.",
            progress, (cancelled) => unpackZip(zip, progress, cancelled, again));
        if (zip.handle && !found.known) {
            // Without it the project is as good, only saving to the same file is not possible
            await rememberZipHandle(found.record.id, zip.handle).catch((error: unknown) => console.warn("Could not keep the zip's handle", error));
        }
        return found;
    };
    const isOpenHere = (record: ProjectRecord) => browserProjectId(options.get("url") ?? "") === record.id;
    /** Within a press, if a project is open in this tab */
    const go = async (record: ProjectRecord) => {
        if (!isOpenHere(record)) {
            await goTo(record);
        }
    };
    try {
        let { record, known, differs } = await unpack(false);
        if (known && differs) {
            const answer = await dialog.ask(name, [alreadyThere(record), element("p", { class: "name" }, describeOpened(record))], [
                { answer: "open", label: "Open the project with your changes", focus: true },
                { answer: "again", label: "Open the zip again as a new project" },
                { answer: "close", label: "Cancel" }
            ]);
            if (answer === "open") {
                await go(record);
            }
            if (answer !== "again") {
                return;
            }
            ({ record, known } = await unpack(true));
        }
        if (known && isOpenHere(record)) {
            await dialog.ask(name, ["This zip is the project that is open in this tab."], [{ answer: "close", label: "Close" }]);
        } else if (!known && zed.getService("fs").isEmpty) {
            await go(record);
        } else if (await dialog.ask(name, [known ? alreadyHere(record) : "The zip is unpacked. A project is open in this tab, so the zip gets a tab of its own."], [
            { answer: "open", label: zed.getService("fs").isEmpty ? "Open the project" : "Open in a new tab", focus: true },
            { answer: "close", label: "Not now" }
        ]) === "open") {
            await go(record);
        }
    } catch (error) {
        if (error instanceof Cancelled) {
            return;
        }
        if (!(error instanceof ZipError)) {
            console.error("Could not open a zip file:", error);
        }
        await dialog.ask(name + " was not opened", [(error instanceof ZipError ? error.message : describeError(error)) + " Nothing of it was kept."],
            [{ answer: "close", label: "Close" }]);
    }
}
