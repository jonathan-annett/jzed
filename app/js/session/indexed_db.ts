/** Sessions in a database of their own, in a page or a worker. */
import type { SessionRecord, SessionStorage } from "./storage.ts";

export const DATABASE = "jzed-sessions";
const VERSION = 1;
const RECORDS = "records";
const UPDATES = "updates";
const BY_SESSION = "session";

interface StoredUpdate {
    session: string;
    update: Uint8Array;
}

/** Records of sessions, each with its log of updates. `more` is made besides those two */
export abstract class SessionDatabase<Kept extends { id: string }> {
    private database: Promise<IDBDatabase> | null = null;

    constructor(private readonly factory: IDBFactory, private readonly name: string, private readonly more: readonly { store: string; keyPath: string[] }[] = []) {}

    records() {
        return this.run<Kept[]>("readonly", (records, _updates, done) => {
            records.getAll().onsuccess = result(done);
        }, []);
    }

    record(id: string) {
        return this.run<Kept | null>("readonly", (records, _updates, done) => {
            records.get(id).onsuccess = result((record: Kept | undefined) => done(record ?? null));
        }, null);
    }

    load(id: string) {
        return this.run<Uint8Array[]>("readonly", (_records, updates, done) => {
            // By the key of the store within one session, which only grows
            updates.index(BY_SESSION).getAll(id).onsuccess = result((found: StoredUpdate[]) => done(found.map(({ update }) => update)));
        }, []);
    }

    append(id: string, update: Uint8Array) {
        return this.run<boolean>("readwrite", (records, updates, done) => {
            records.count(id).onsuccess = result((count) => {
                if (count) {
                    this.add(updates, id, update);
                    done(true);
                }
            });
        }, false);
    }

    compact(id: string, merge: (updates: Uint8Array[]) => Uint8Array) {
        return this.run<boolean>("readwrite", (records, updates, done, fail) => {
            records.count(id).onsuccess = result((count) => {
                if (!count) {
                    return;
                }
                updates.index(BY_SESSION).getAll(id).onsuccess = result((found: StoredUpdate[]) => {
                    let update: Uint8Array;
                    try {
                        update = merge(found.map((stored) => stored.update));
                    } catch (error) {
                        fail(error);
                        return;
                    }
                    this.clear(updates, id, () => {
                        updates.add({ session: id, update } satisfies StoredUpdate);
                        done(true);
                    });
                });
            });
        }, false);
    }

    remove(id: string) {
        return this.run<void>("readwrite", (records, updates, _done, _fail, transaction) => this.erase(transaction, records, updates, id), undefined);
    }

    protected erase(_transaction: IDBTransaction, records: IDBObjectStore, updates: IDBObjectStore, id: string) {
        records.delete(id);
        this.clear(updates, id, () => {});
    }

    async close() {
        (await this.database)?.close();
        this.database = null;
    }

    protected add(updates: IDBObjectStore, id: string, update: Uint8Array) {
        updates.add({ session: id, update } satisfies StoredUpdate);
    }

    private clear(updates: IDBObjectStore, id: string, then: () => void) {
        updates.index(BY_SESSION).getAllKeys(id).onsuccess = result((keys: IDBValidKey[]) => {
            for (const key of keys) {
                updates.delete(key);
            }
            then();
        });
    }

    /** One transaction over all stores. Its result counts only when it is complete. */
    protected async run<T>(
        mode: IDBTransactionMode,
        work: (records: IDBObjectStore, updates: IDBObjectStore, done: (value: T) => void, fail: (error: unknown) => void, transaction: IDBTransaction) => void,
        otherwise: T
    ): Promise<T> {
        const database = await this.open();
        return new Promise<T>((resolve, reject) => {
            let value = otherwise;
            let reason: unknown = null;
            const transaction = database.transaction([RECORDS, UPDATES, ...this.more.map(({ store }) => store)], mode);
            transaction.oncomplete = () => resolve(value);
            transaction.onabort = () => reject(reason ?? transaction.error ?? new Error("The database gave up"));
            work(transaction.objectStore(RECORDS), transaction.objectStore(UPDATES), (found) => value = found, (error) => {
                reason = error;
                transaction.abort();
            }, transaction);
        });
    }

    private open(): Promise<IDBDatabase> {
        this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
            const request = this.factory.open(this.name, VERSION);
            request.onupgradeneeded = () => {
                const database = request.result;
                database.createObjectStore(RECORDS, { keyPath: "id" });
                database.createObjectStore(UPDATES, { autoIncrement: true }).createIndex(BY_SESSION, "session");
                this.more.forEach(({ store, keyPath }) => database.createObjectStore(store, { keyPath }));
            };
            request.onsuccess = () => {
                const database = request.result;
                const again = () => this.database = null;
                database.onclose = again;
                // Another tab has a newer version of the editor, or deletes it all
                database.onversionchange = () => {
                    database.close();
                    again();
                };
                resolve(database);
            };
            request.onerror = () => reject(request.error);
        }).catch((error) => {
            this.database = null;
            throw error;
        });
        return this.database;
    }
}

export class IndexedDbStorage extends SessionDatabase<SessionRecord> implements SessionStorage {
    constructor(factory: IDBFactory = globalThis.indexedDB, name = DATABASE) {
        super(factory, name);
    }

    keep({ id, relay, key, name, device, added }: SessionRecord) {
        // Member by member, so that nothing else can slip in
        return this.run<void>("readwrite", (records) => void records.put({ id, relay, key, name, device, added }), undefined);
    }
}

export function result<T>(then: (value: T) => void) {
    return (event: Event) => then((event.target as IDBRequest<T>).result);
}
