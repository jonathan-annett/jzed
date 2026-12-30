/**
 * What a holder keeps of the sessions it holds: apart from those that were
 * joined, in a database of its own.
 *
 * The key of a session must reach each new device, and the owner secret must
 * reach the relay to end it. So both have to be readable by this program at those
 * two moments. In the record they are sealed with a key that cannot be exported
 * (`guard`), and `key`, which is used all the time, cannot be exported either.
 * That keeps them out of anything that prints, copies or sends a record. It is no
 * protection from other code of the same origin, which can use `guard` as well.
 */
import { fromUtf8, isKeyText, seal, unseal, utf8, type Bytes } from "./crypto.ts";
import type { CryptoLike } from "./environment.ts";
import { SessionError } from "./errors.ts";
import { result, SessionDatabase } from "./indexed_db.ts";
import type { CopyStorage } from "./offline_copy.ts";

export interface HostRecord {
    id: string;
    /** Origin of the relay */
    relay: string;
    /** Whose files these are: the address of the project. It never leaves this browser */
    project: string;
    /** Not exportable */
    key: CryptoKey;
    /** The hash of the owner secret, which is no secret itself */
    claim: string;
    /** Not exportable. Opens `secrets` */
    guard: CryptoKey;
    secrets: Bytes;
    /** In ms */
    created: number;
}

export interface HostSecrets {
    key: string;
    owner: string;
}

export async function sealSecrets(crypto: CryptoLike, { key, owner }: HostSecrets): Promise<Pick<HostRecord, "guard" | "secrets">> {
    const guard = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]) as CryptoKey;
    return { guard, secrets: await seal(crypto, guard, utf8(key + owner)) };
}

/** Only for handing the session to a device, or for ending it. Do not keep the result */
export async function openSecrets(crypto: CryptoLike, { guard, secrets }: Pick<HostRecord, "guard" | "secrets">): Promise<HostSecrets> {
    const plain = await unseal(crypto, guard, secrets);
    const text = plain && fromUtf8(plain);
    plain?.fill(0);
    const [key, owner] = [text?.slice(0, 43), text?.slice(43)];
    if (!isKeyText(key) || !isKeyText(owner)) {
        throw new SessionError("bad-record", "The record of this session is damaged");
    }
    return { key, owner };
}

/** The first content of a session that takes the place of another */
export interface HostSeed {
    update: Uint8Array;
    bases: ReadonlyMap<string, string>;
}

/**
 * As in `SessionStorage`, nothing is written for a session without a record, so
 * that one that was ended stays gone.
 *
 * A *base* is the text of a file as it was last read from or written to the disk.
 * With it, a change by another program can be told from one in the session. A
 * file without a base is one that this holder has not read.
 */
export interface HostStorage extends CopyStorage {
    records(): Promise<HostRecord[]>;
    /** With `replaces`, in one step: the new session is there with its content, and the old one is gone */
    keep(record: HostRecord, replaces?: { id: string; seed: HostSeed }): Promise<void>;
    remove(id: string): Promise<void>;
    bases(id: string): Promise<Map<string, string>>;
    /** Null: the file counts as unread again */
    keepBase(id: string, path: string, text: string | null): Promise<void>;
}

/** For tests */
export class MemoryHostStorage implements HostStorage {
    private readonly sessions = new Map<string, { record: HostRecord; updates: Uint8Array[]; bases: Map<string, string> }>();

    async records() {
        return [...this.sessions.values()].map(({ record }) => ({ ...record }));
    }

    async keep(record: HostRecord, replaces?: { id: string; seed: HostSeed }) {
        this.sessions.set(record.id, {
            record: { ...record }, updates: replaces ? [replaces.seed.update] : [], bases: new Map(replaces?.seed.bases)
        });
        if (replaces) {
            this.sessions.delete(replaces.id);
        }
    }

    async load(id: string) {
        return [...this.sessions.get(id)?.updates ?? []];
    }

    async append(id: string, update: Uint8Array) {
        const found = this.sessions.get(id);
        found?.updates.push(update.slice());
        return !!found;
    }

    async compact(id: string, merge: (updates: Uint8Array[]) => Uint8Array) {
        const found = this.sessions.get(id);
        if (found) {
            found.updates = [merge(found.updates)];
        }
        return !!found;
    }

    async remove(id: string) {
        this.sessions.delete(id);
    }

    async bases(id: string) {
        return new Map(this.sessions.get(id)?.bases);
    }

    async keepBase(id: string, path: string, text: string | null) {
        const bases = this.sessions.get(id)?.bases;
        if (text === null) {
            bases?.delete(path);
        } else {
            bases?.set(path, text);
        }
    }
}

export const HOST_DATABASE = "jzed-held-sessions";
const BASES = "bases";

interface StoredBase {
    session: string;
    path: string;
    text: string;
}

/** All of a session: arrays come after every string */
const allOf = (id: string) => IDBKeyRange.bound([id], [id, []]);

export class IndexedDbHostStorage extends SessionDatabase<HostRecord> implements HostStorage {
    constructor(factory: IDBFactory = globalThis.indexedDB, name = HOST_DATABASE) {
        super(factory, name, [{ store: BASES, keyPath: ["session", "path"] }]);
    }

    keep({ id, relay, project, key, claim, guard, secrets, created }: HostRecord, replaces?: { id: string; seed: HostSeed }) {
        return this.run<void>("readwrite", (records, updates, _done, _fail, transaction) => {
            // Member by member, so that nothing else can slip in
            records.put({ id, relay, project, key, claim, guard, secrets, created } satisfies HostRecord);
            if (replaces) {
                this.add(updates, id, replaces.seed.update);
                const bases = transaction.objectStore(BASES);
                replaces.seed.bases.forEach((text, path) => bases.put({ session: id, path, text } satisfies StoredBase));
                this.erase(transaction, records, updates, replaces.id);
            }
        }, undefined);
    }

    bases(id: string) {
        return this.run<Map<string, string>>("readonly", (_records, _updates, done, _fail, transaction) => {
            transaction.objectStore(BASES).getAll(allOf(id)).onsuccess =
                result((found: StoredBase[]) => done(new Map(found.map(({ path, text }) => [path, text]))));
        }, new Map());
    }

    keepBase(id: string, path: string, text: string | null) {
        return this.run<void>("readwrite", (records, _updates, _done, _fail, transaction) => {
            const bases = transaction.objectStore(BASES);
            if (text === null) {
                bases.delete([id, path]);
                return;
            }
            records.count(id).onsuccess = result((count) => {
                if (count) {
                    bases.put({ session: id, path, text } satisfies StoredBase);
                }
            });
        }, undefined);
    }

    protected override erase(transaction: IDBTransaction, records: IDBObjectStore, updates: IDBObjectStore, id: string) {
        super.erase(transaction, records, updates, id);
        transaction.objectStore(BASES).delete(allOf(id));
    }
}
