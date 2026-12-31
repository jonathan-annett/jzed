/**
 * The address of a browser project, whose files are in the private storage
 * (`../zip/store.ts`): `browser:` and the project's id. Projects that the first
 * version made from a zip have `zip:` and the id, and keep that: the trust, the
 * served site and the recent projects all go by the address. Both kinds of
 * address count alike everywhere, and each project has one that is its own
 * (`projectAddress` there); the other one leads to it.
 *
 * Small on purpose, as it is loaded with the editor. Everything else about
 * browser projects is loaded when one is made, or if one is kept.
 */

/** What a browser project's address begins with; alone it is the picker's entry for a new one */
export const BROWSER_SCHEME = "browser:";
/** The same of a project of the first version; alone it is the picker's entry for a zip */
export const ZIP_SCHEME = "zip:";

/** The picker's entry for a repository on GitHub. No project has this address: what is fetched is a browser project */
export const GITHUB_ENTRY = "github:";

/** The project's id, or null if this is not the address of a browser project */
export function browserProjectId(url: string): string | null {
    const found = /^(?:browser|zip):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(url);
    return found ? found[1]! : null;
}

/** Every address that can lead to the project */
export const projectAddresses = (id: string) => [BROWSER_SCHEME + id, ZIP_SCHEME + id];

let withZip: boolean | null = null;

/** Whether the project that is open here has a zip that it can be saved to. Null until that is known */
export const openedHasZip = () => withZip;
export const setOpenedHasZip = (has: boolean) => void (withZip = has);

/** Whether this browser can keep unpacked projects. It must be able to write to its private storage from a page */
export const canOpenZips = () => typeof navigator.storage?.getDirectory === "function" && !!navigator.locks &&
    "createWritable" in (globalThis.FileSystemFileHandle?.prototype ?? {});

const STORE_MARK = "zedZipProjects";
/** What the browser said when it was asked to keep the private storage: "yes" or "no". See `../zip/keep.ts` */
export const KEEP_ANSWER = "zedZipKeep";

/** Whether there may be something in the store, be it a leftover. Asks no storage that takes time, so that it can be asked at every start */
export const zipsKept = () => localStorage.getItem(STORE_MARK) !== null;

export function markZipsKept(some: boolean): void {
    if (some) {
        localStorage.setItem(STORE_MARK, "1");
    } else {
        localStorage.removeItem(STORE_MARK);
        localStorage.removeItem(KEEP_ANSWER);
    }
}

/**
 * The key in localStorage that is there as long as project `id` is. Its value is
 * "seen" once the user has read where the files are.
 */
export const zipMarker = (id: string) => "zedZipProject:" + id;

/** Whether this address is of a browser project that has been removed here */
export function browserProjectGone(url: string): boolean {
    const id = browserProjectId(url);
    return id !== null && localStorage.getItem(zipMarker(id)) === null;
}
