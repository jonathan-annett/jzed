/**
 * Where sessions are kept on this side: the record of each, with its key, and
 * the offline copy of its document as a log of Yjs updates.
 *
 * The rule for every storage: `append` and `compact` never bring back a session
 * that was removed, so that one that was forgotten or revoked stays gone, also
 * when another tab was just writing.
 */

export interface SessionRecord {
    id: string;
    /** Origin of the relay */
    relay: string;
    /** Not exportable. It is stored as it is, never as text */
    key: CryptoKey;
    /** Chosen by the other side: text only */
    name: string;
    /** Chosen by the other side: text only */
    device: string;
    /** When it was paired, in ms */
    added: number;
}

export interface SessionStorage {
    records(): Promise<SessionRecord[]>;
    record(id: string): Promise<SessionRecord | null>;
    /** Adds a record or replaces it, leaving the offline copy alone */
    keep(record: SessionRecord): Promise<void>;
    /** The offline copy, in the order in which it was written */
    load(id: string): Promise<Uint8Array[]>;
    /** Resolves when the update is stored: true, or false if there is no such session */
    append(id: string, update: Uint8Array): Promise<boolean>;
    /**
     * Replaces the whole copy by one update, made by `merge` from all that is
     * stored at that moment, in one step. False if there is no such session.
     */
    compact(id: string, merge: (updates: Uint8Array[]) => Uint8Array): Promise<boolean>;
    /** Deletes the record and the copy together */
    remove(id: string): Promise<void>;
}

/** Lasts as long as the program. For tests, and for participants that keep nothing. */
export class MemoryStorage implements SessionStorage {
    private readonly sessions = new Map<string, { record: SessionRecord; updates: Uint8Array[] }>();

    async records() {
        return [...this.sessions.values()].map(({ record }) => ({ ...record }));
    }

    async record(id: string) {
        const found = this.sessions.get(id);
        return found ? { ...found.record } : null;
    }

    async keep(record: SessionRecord) {
        this.sessions.set(record.id, { updates: [], ...this.sessions.get(record.id), record: { ...record } });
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
}
