/**
 * The zip files of the projects, where the browser gave a handle: the file that
 * was opened, or the one that was saved last. With it the zip can be written,
 * after the browser has asked the user. A handle fits only into IndexedDB, not
 * into the project's record. No `zed/*` call reads this database.
 */
const DATABASE = "zed-zip-files";
const STORE = "files";
/** Under the project's id with this behind it: what jZed left on the disk when it wrote the file last */
const WRITTEN = ":written";

/** Tells whether a file is still as jZed wrote it */
export interface FileStamp {
    readonly size: number;
    readonly modified: number;
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        const opening = indexedDB.open(DATABASE, 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
            const db = opening.result;
            const transaction = db.transaction(STORE, mode);
            const request = action(transaction.objectStore(STORE));
            transaction.oncomplete = () => {
                db.close();
                resolve(request.result);
            };
            transaction.onabort = () => {
                db.close();
                reject(transaction.error ?? request.error);
            };
        };
    });
}

export const rememberZipHandle = (id: string, handle: FileSystemFileHandle) => run("readwrite", (store) => store.put(handle, id));
/** After the file was written: the handle to use from now on, and how the file is now */
export const rememberWritten = (id: string, handle: FileSystemFileHandle, stamp: FileStamp) => run("readwrite", (store) => {
    store.put(stamp, id + WRITTEN);
    return store.put(handle, id);
});
/** How the file was when jZed last wrote it, or nothing if it never did */
export const writtenStamp = (id: string) => run<FileStamp | undefined>("readonly", (store) => store.get(id + WRITTEN));
export const zipHandle = (id: string) => run<FileSystemFileHandle | undefined>("readonly", (store) => store.get(id));
export const forgetZipHandle = (id: string) => run("readwrite", (store) => {
    store.delete(id + WRITTEN);
    return store.delete(id);
});
