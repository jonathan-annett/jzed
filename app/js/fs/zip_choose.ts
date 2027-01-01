/**
 * The ways in which a zip gets to the editor: chosen in the browser's own dialog,
 * or dropped. Small, as it is loaded with the editor, and because the browser
 * shows its dialog only right after a click or key press.
 */
import { describeError, showNotice } from "../lib/notices.js";
import { canOpenZips } from "./zip_address.ts";

/** A zip that the user has given to the editor */
export interface GivenZip {
    readonly file: File;
    /** With it the file can be written later, if the user allows that. Not every browser gives one */
    readonly handle: FileSystemFileHandle | null;
}

type OpenPicker = (options: {
    id: string;
    types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle[]>;

export const CANNOT_OPEN_ZIPS = "This browser cannot open zip files or make browser projects: it does not let a page write to private storage";

/** Must be called from a click or key press. `null` if the user chooses nothing. */
async function choose(): Promise<GivenZip | null> {
    const { showOpenFilePicker } = window as { showOpenFilePicker?: OpenPicker };
    if (showOpenFilePicker) {
        try {
            const [handle] = await showOpenFilePicker.call(window, {
                id: "jzed-zip", types: [{ description: "Zip file", accept: { "application/zip": [".zip"] } }]
            });
            return handle ? { file: await handle.getFile(), handle } : null;
        } catch (error) {
            if ((error as Error).name === "AbortError") {
                return null;
            }
            throw error;
        }
    }
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".zip,application/zip";
        input.addEventListener("change", () => resolve(input.files?.[0] ? { file: input.files[0], handle: null } : null));
        input.addEventListener("cancel", () => resolve(null));
        input.click();
    });
}

/** One at a time: two unpacking at once would only get in each other's way */
let busy = false;

async function alone(sentence: string, action: () => Promise<void>): Promise<void> {
    if (busy) {
        return;
    }
    busy = true;
    try {
        await reported(sentence, action);
    } finally {
        busy = false;
    }
}

/** Says so if it fails */
async function reported(sentence: string, action: () => Promise<void>): Promise<void> {
    try {
        await action();
    } catch (error) {
        console.error(sentence + ":", error);
        showNotice("zip:open", `${sentence} (${describeError(error)}). Loading the page again may help.`);
    }
}

const open = (given: Promise<GivenZip | null>) => alone("The zip file could not be opened", async () => {
    const zip = await given;
    if (zip) {
        await (await import("../zip/open_dialog.ts")).openZipFile(zip);
    }
});

/** Asks for a name, and makes a project with no files but one that says what it is. Resolves as `chooseAndOpenZip` */
export function makeBrowserProject(): Promise<void> {
    if (!canOpenZips()) {
        showNotice("zip:open", CANNOT_OPEN_ZIPS + ".");
        return Promise.resolve();
    }
    return alone("The browser project could not be made", async () => (await import("../zip/new_dialog.ts")).newProject());
}

/** Asks for a token for GitHub and holds it in the memory of this tab: for private repositories. Resolves when the dialog is closed */
export function setGithubToken(): Promise<void> {
    return alone("The token could not be set", async () => (await import("../zip/github_token_dialog.ts")).setGithubToken());
}

/**
 * Forgets the token for GitHub, if one is held, and says which it was. Not `alone`: it opens no dialog, is never
 * left out because of another command, and no command that follows it at once is left out because of it
 */
export function forgetGithubToken(): Promise<void> {
    return reported("The token could not be forgotten", async () => (await import("../zip/github_token_dialog.ts")).forgetGithubToken());
}

/** Asks which repository on GitHub, fetches its files and makes a browser project of them. Resolves as `chooseAndOpenZip` */
export function openGithubRepository(): Promise<void> {
    if (!canOpenZips()) {
        showNotice("zip:open", CANNOT_OPEN_ZIPS + ".");
        return Promise.resolve();
    }
    return alone("The repository could not be opened", async () => (await import("../zip/github_open_dialog.ts")).openGithubRepository());
}

/** Lets the user choose a zip and opens it. Resolves when that is over; the page may be on its way to the project then */
export function chooseAndOpenZip(): Promise<void> {
    if (!canOpenZips()) {
        showNotice("zip:open", CANNOT_OPEN_ZIPS + ".");
        return Promise.resolve();
    }
    return busy ? Promise.resolve() : open(choose());
}

/**
 * What opens the dropped zip. `null` if something else was dropped, or more than
 * one thing. Must be called while the event is handled.
 */
export function droppedZip(data: DataTransfer): { name: string; open(): Promise<void> } | null {
    const item = data.items.length === 1 ? data.items[0]! : null;
    const file = item?.kind === "file" ? item.getAsFile() : null;
    if (!item || !file || !/\.zip$/i.test(file.name) || item.webkitGetAsEntry?.()?.isDirectory || !canOpenZips()) {
        return null;
    }
    const { getAsFileSystemHandle } = item as { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };
    // Without a handle the zip can be opened as well
    const handle = getAsFileSystemHandle ? getAsFileSystemHandle.call(item).catch(() => null) : Promise.resolve(null);
    return {
        name: file.name,
        open: () => open(handle.then((found) => ({ file, handle: found?.kind === "file" ? found as FileSystemFileHandle : null })))
    };
}

/** What to do with a zip that was dropped on an open project */
export const askAboutDroppedZip = async (name: string) => (await import("../zip/drop_dialog.ts")).askAboutDroppedZip(name);
