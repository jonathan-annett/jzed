/**
 * Whether the browser keeps the private storage. Without its promise it may
 * remove the files by itself when the disk runs low.
 */
import { KEEP_ANSWER, zipsKept } from "../fs/zip_address.ts";
import { ZipError } from "./errors.ts";
import { ZIP_LIMITS } from "./read.ts";

/** Firefox asks the user, who need not answer: the project is opened all the same */
const WAIT = 3_000;

/**
 * Asks the browser once for as long as there are browser projects. Call it from the
 * user's act of opening a zip or making a project. Resolves when there is an answer, or after a while.
 */
export async function askToKeep(): Promise<void> {
    if (!navigator.storage.persist || localStorage.getItem(KEEP_ANSWER) !== null) {
        return;
    }
    const asked = navigator.storage.persist().then((kept) => {
        // Not if the unpack was cancelled meanwhile
        if (zipsKept()) {
            localStorage.setItem(KEEP_ANSWER, kept ? "yes" : "no");
        }
    }).catch((error: unknown) => console.warn("Could not ask the browser to keep its private storage", error));
    await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, WAIT))]);
}

/** What the browser has said about it, in one sentence. Only a yes counts as one */
export const keepSentence = (hasZip: boolean) => localStorage.getItem(KEEP_ANSWER) === "yes" ?
    "The browser has agreed to keep these files until this site's data is cleared." :
    "The browser may remove these files by itself when the disk runs low, so " + (hasZip ? "save the zip." : "keep a copy on your disk.");

/** Throws if `bytes`, as a zip states them, cannot fit, going by what the browser says about its room */
export async function checkRoom(bytes: number): Promise<void> {
    const { quota, usage } = await navigator.storage.estimate?.().catch(() => null) ?? {};
    if (quota !== undefined && usage !== undefined && Math.min(bytes, ZIP_LIMITS.bytes) > quota - usage) {
        throw new ZipError("storage-full");
    }
}
