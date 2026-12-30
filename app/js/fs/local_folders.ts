/**
 * The folders the user has opened: their directory handles, the editor state
 * of each, and large recovery copies, in the IndexedDB database
 * `zed-local-folders`. No `zed/*` call reads or writes this database, and no
 * handle is ever sent to the extension sandbox.
 *
 * That does not put the handles out of reach of extension code: it runs in a
 * Worker of the same origin and can open any IndexedDB database itself. Only
 * moving the sandbox to another origin closes that.
 */
import type { RecoveryCopy } from "../../types/fs";
import { discardRecovery, type RecoveryOverflow } from "./recovery.ts";
import { setProjectTrusted } from "../lib/project_trust.js";
import { serveLabelKey } from "../serve/label.ts";

/** The database name */
export const LOCAL_FOLDERS_DB = "zed-local-folders";

/** A folder that can be reopened */
export interface LocalFolder {
    /** Random; the project URL is `local:<id>` */
    id: string;
    name: string;
    handle: FileSystemDirectoryHandle;
}

type StoreName = "folders" | "state" | "recovery";

/** True if this browser can open folders */
export function canOpenFolders(): boolean {
    return typeof window.showDirectoryPicker === "function";
}

/** The folder id of a `local:<id>` project URL, or null */
export function folderId(url: string): string | null {
    const found = /^local:([A-Za-z0-9-]+)$/.exec(url);
    return found ? found[1]! : null;
}

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(LOCAL_FOLDERS_DB, 1);
        request.onupgradeneeded = () => {
            for (const name of ["folders", "state", "recovery"] satisfies StoreName[]) {
                request.result.createObjectStore(name);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
            database = null;
            reject(request.error);
        };
    });
    return database;
}

// One request in its own transaction, resolved when that has committed
async function run<T>(
    store: StoreName,
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(store, mode);
        const request = action(transaction.objectStore(store));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error ?? request.error);
    });
}

/** The folder with this id, if it is remembered */
export function getFolder(id: string): Promise<LocalFolder | undefined> {
    return run("folders", "readonly", (store) => store.get(id) as IDBRequest<LocalFolder | undefined>);
}

/**
 * Stores a chosen folder and returns it. A folder opened before keeps its id,
 * and so its history entry, state and trust. With `id`, that entry is pointed
 * at `handle` (the folder was chosen again after it went missing), and is no
 * longer trusted, as it may be a different folder. For the same reason it gets
 * another address when it is served.
 */
export async function rememberFolder(handle: FileSystemDirectoryHandle, id?: string): Promise<LocalFolder> {
    if (id === undefined) {
        const known = await run("folders", "readonly", (store) => store.getAll() as IDBRequest<LocalFolder[]>);
        for (const folder of known) {
            if (await folder.handle.isSameEntry(handle).catch(() => false)) {
                id = folder.id;
                break;
            }
        }
    } else {
        forgetDecisions("local:" + id);
    }
    const folder: LocalFolder = { id: id ?? crypto.randomUUID(), name: handle.name, handle };
    await run("folders", "readwrite", (store) => store.put(folder, folder.id));
    return folder;
}

/**
 * Removes everything this browser holds about a folder: the handle, the editor
 * state, unsaved copies, the trust decision and the address at which it was
 * served. The folder itself is untouched.
 */
export async function forgetFolder(id: string): Promise<void> {
    forgetDecisions("local:" + id);
    await run("folders", "readwrite", (store) => store.delete(id));
    await forgetEditing(id);
}

/** The addresses of the folders opened here before that are `handle`, are inside it, or hold it */
export async function knownFoldersAround(handle: FileSystemDirectoryHandle): Promise<string[]> {
    const known = await run("folders", "readonly", (store) => store.getAll() as IDBRequest<LocalFolder[]>);
    const found = await Promise.all(known.map(async (folder) =>
        await handle.resolve(folder.handle).catch(() => null) ?? await folder.handle.resolve(handle).catch(() => null)));
    return known.filter((_, i) => found[i]).map(({ id }) => "local:" + id);
}

/** Forgets that the project is trusted, and the address at which it was served */
export function forgetDecisions(url: string): void {
    setProjectTrusted(url, false);
    localStorage.removeItem(serveLabelKey(url));
}

/** Removes the editor state and the unsaved copies of the project with this id */
export async function forgetEditing(id: string): Promise<void> {
    await run("state", "readwrite", (store) => store.delete(id));
    await discardRecovery(localStorage, recoveryOverflow, id);
}

/** Shows the folder picker. Must be called from a click or key press. */
export function pickFolder(): Promise<FileSystemDirectoryHandle> {
    return window.showDirectoryPicker!({ mode: "readwrite", id: "jzed" });
}

/** The editor's state file of a folder, kept here and not in the folder */
export const folderState = {
    read(id: string): Promise<string | undefined> {
        return run("state", "readonly", (store) => store.get(id) as IDBRequest<string | undefined>);
    },
    async write(id: string, json: string): Promise<void> {
        await run("state", "readwrite", (store) => store.put(json, id));
    }
};

/** Recovery copies that do not fit in localStorage */
export const recoveryOverflow: RecoveryOverflow = {
    async put(key, copy) {
        await run("recovery", "readwrite", (store) => store.put(copy, key));
    },
    async delete(key) {
        await run("recovery", "readwrite", (store) => store.delete(key));
    },
    async all(prefix) {
        const range = IDBKeyRange.bound(prefix, prefix + "\uffff");
        const keys = await run("recovery", "readonly", (store) => store.getAllKeys(range));
        const copies = await run("recovery", "readonly", (store) => store.getAll(range) as IDBRequest<RecoveryCopy[]>);
        return keys.map((key, i) => [key as string, copies[i]!]);
    }
};
