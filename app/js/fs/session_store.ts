/**
 * What this browser keeps about session projects besides the session itself: in
 * the database `jzed-session-projects`, which session each local id stands for,
 * the editor state of each, and large recovery copies. The sessions, with their
 * keys and offline copies, are in the library's own `jzed-sessions`.
 *
 * As there, nothing is written for a project that is gone: another tab that
 * still has it open cannot bring back a part of one that was forgotten. For
 * copies in localStorage a marker (`projectMarker`) does the same.
 */
import type { RecoveryCopy, RecoveryStore } from "../../types/fs";
import { discardRecovery, recoveryStore, type RecoveryOverflow } from "./recovery.ts";
import { projectDatabaseName, projectMarker, SESSION_SCHEME } from "./session_address.ts";

export const SESSION_PROJECTS_DB = "jzed-session-projects";

/** A session that can be opened as a project */
export interface SessionProject {
    /** Random; the project's address is `aceedit:<id>` */
    id: string;
    /** The id of the session. It stays in this database */
    session: string;
}

type StoreName = "projects" | "state" | "recovery";

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(SESSION_PROJECTS_DB, 1);
        request.onupgradeneeded = () => {
            request.result.createObjectStore("projects", { keyPath: "id" }).createIndex("session", "session", { unique: true });
            request.result.createObjectStore("state");
            request.result.createObjectStore("recovery");
        };
        request.onsuccess = () => {
            request.result.onversionchange = () => {
                request.result.close();
                database = null;
            };
            resolve(request.result);
        };
        request.onerror = () => {
            database = null;
            reject(request.error);
        };
    });
    return database;
}

/** Runs `work` in one transaction; what it gives to `done` counts when that is complete */
async function run<T>(stores: StoreName[], mode: IDBTransactionMode, otherwise: T,
    work: (store: (name: StoreName) => IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
        let value = otherwise;
        const transaction = db.transaction(stores, mode);
        transaction.oncomplete = () => resolve(value);
        transaction.onabort = () => reject(transaction.error);
        work((name) => transaction.objectStore(name), (found) => value = found);
    });
}

const get = <T>(store: StoreName, key: string) => run<T | undefined>([store], "readonly", undefined, (of, done) => {
    const request = of(store).get(key);
    request.onsuccess = () => done(request.result as T | undefined);
});

/** Writes something of project `id`, unless the project is gone */
const putFor = (id: string, store: "state" | "recovery", key: string, value: unknown) =>
    run<void>(["projects", store], "readwrite", undefined, (of) => {
        const count = of("projects").count(id);
        count.onsuccess = () => {
            if (count.result) {
                of(store).put(value, key);
            }
        };
    });

/** The project of this session: the one it has already, or a new one */
export async function projectFor(session: string): Promise<SessionProject> {
    const fresh: SessionProject = { id: crypto.randomUUID(), session };
    const project = await run<SessionProject>(["projects"], "readwrite", fresh, (of, done) => {
        const known = of("projects").index("session").get(session);
        known.onsuccess = () => {
            if (known.result) {
                done(known.result as SessionProject);
            } else {
                of("projects").add(fresh);
            }
        };
    });
    localStorage.setItem(projectMarker(project.id), "1");
    return project;
}

export const getProject = (id: string) => get<SessionProject>("projects", id);

export const allProjects = () => run<SessionProject[]>(["projects"], "readonly", [], (of, done) => {
    const request = of("projects").getAll();
    request.onsuccess = () => done(request.result as SessionProject[]);
});

/** Removes everything that this database and localStorage hold about a project */
export async function removeProject(id: string): Promise<void> {
    // First, and at once: from now on no tab keeps another copy
    localStorage.removeItem(projectMarker(id));
    await run<void>(["projects", "state"], "readwrite", undefined, (of) => {
        of("projects").delete(id);
        of("state").delete(id);
    });
    await discardRecovery(localStorage, overflowFor(id), id);
}

/** How long another tab may take to let go of a database */
const BLOCKED = 3_000;

/**
 * Deletes the database that `db.js` keeps for a project. It holds names from the
 * files. Tabs that have it open close it when asked (`dep/zedb.js`).
 */
export function removeProjectDatabase(id: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(projectDatabaseName(SESSION_SCHEME + id));
        let timer: ReturnType<typeof setTimeout> | undefined;
        const done = (error?: unknown) => {
            clearTimeout(timer);
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        };
        request.onsuccess = () => done();
        request.onerror = () => done(request.error);
        request.onblocked = () => timer = setTimeout(() => done(new Error("A database is still in use in another tab")), BLOCKED);
    });
}

/** The editor's state file of a project */
export const sessionState = {
    read: (id: string) => get<string>("state", id),
    write: (id: string, json: string) => putFor(id, "state", id, json)
};

/** Recovery copies that do not fit in localStorage */
function overflowFor(id: string): RecoveryOverflow {
    return {
        put: (key, copy) => putFor(id, "recovery", key, copy),
        delete: (key) => run<void>(["recovery"], "readwrite", undefined, (of) => void of("recovery").delete(key)),
        all: (prefix) => run<[string, RecoveryCopy][]>(["recovery"], "readonly", [], (of, done) => {
            const found: [string, RecoveryCopy][] = [];
            const request = of("recovery").openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"));
            request.onsuccess = () => {
                const cursor = request.result;
                if (cursor) {
                    found.push([cursor.key as string, cursor.value as RecoveryCopy]);
                    cursor.continue();
                } else {
                    done(found);
                }
            };
        })
    };
}

/** Copies of unsaved text, as for a folder, but none for a project that is gone */
export function sessionRecovery(id: string): RecoveryStore {
    const store = recoveryStore(localStorage, overflowFor(id), id, crypto.randomUUID().slice(0, 8));
    return {
        ...store,
        keep(path, text, base) {
            if (localStorage.getItem(projectMarker(id)) !== null) {
                store.keep(path, text, base);
            }
        }
    };
}
