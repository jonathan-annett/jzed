/**
 * Copies of unsaved text, kept in this browser for the case that the page goes
 * away before the file is written: the tab is closed or crashes, or the save is
 * refused. They are offered when the project is next opened.
 *
 * They are kept in localStorage, because it is written synchronously (a page
 * that is closing gets no second chance) and extension code, which runs in a
 * Worker, cannot reach it. A copy too large for it goes to IndexedDB instead,
 * which is not certain to finish while a page closes.
 */
import type { FsPath, RecoveryCopy, RecoveryStore } from "../../types/fs";

/** Where copies too large for localStorage go */
export interface RecoveryOverflow {
    put(key: string, copy: RecoveryCopy): Promise<void>;
    delete(key: string): Promise<void>;
    all(prefix: string): Promise<[string, RecoveryCopy][]>;
}

const PREFIX = "zedRecovery:";

/** The part of `Storage` that is used */
export type SimpleStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/** The keys and copies of one project */
function stored(storage: SimpleStorage, prefix: string): [string, RecoveryCopy][] {
    const found: [string, RecoveryCopy][] = [];
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key?.startsWith(prefix)) {
            try {
                found.push([key, JSON.parse(storage.getItem(key)!) as RecoveryCopy]);
            } catch {
                // Not one of ours, or damaged: leave it
            }
        }
    }
    return found;
}

/**
 * The copies of one project. `owner` tells apart the tabs that have the project
 * open, so that one does not remove what another still needs.
 */
export function recoveryStore(
    storage: SimpleStorage,
    overflow: RecoveryOverflow,
    project: string,
    owner: string
): RecoveryStore {
    const projectPrefix = PREFIX + project + ":";
    const keyFor = (path: FsPath) => projectPrefix + owner + ":" + path;
    // Paths that have a copy in the overflow store
    const overflowed = new Set<string>();

    return {
        keep(path, text, base) {
            const key = keyFor(path);
            const copy: RecoveryCopy = { key, path, text, savedAt: Date.now(), ...(base === undefined ? {} : { base }) };
            try {
                storage.setItem(key, JSON.stringify(copy));
                if (overflowed.delete(key)) {
                    void overflow.delete(key).catch(() => {});
                }
            } catch {
                // Full: an older copy must not pass for this one
                storage.removeItem(key);
                overflowed.add(key);
                void overflow.put(key, copy).catch((error: unknown) => {
                    console.error("Could not keep a recovery copy of", path, error);
                });
            }
        },
        drop(path) {
            const key = keyFor(path);
            storage.removeItem(key);
            if (overflowed.delete(key)) {
                void overflow.delete(key).catch(() => {});
            }
        },
        async list() {
            const all = new Map<string, RecoveryCopy>(await overflow.all(projectPrefix).catch(() => []));
            for (const [key, copy] of stored(storage, projectPrefix)) {
                all.set(key, copy);
            }
            return [...all.values()].sort((a, b) => b.savedAt - a.savedAt);
        },
        async discard(copy) {
            storage.removeItem(copy.key);
            await overflow.delete(copy.key).catch(() => {});
        }
    };
}

/** Removes every copy of a project (when its folder is forgotten) */
export async function discardRecovery(storage: SimpleStorage, overflow: RecoveryOverflow, project: string): Promise<void> {
    const prefix = PREFIX + project + ":";
    for (const [key] of stored(storage, prefix)) {
        storage.removeItem(key);
    }
    for (const [key] of await overflow.all(prefix)) {
        await overflow.delete(key);
    }
}
