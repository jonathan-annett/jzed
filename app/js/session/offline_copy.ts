/**
 * The copy of an open session's document in this browser: a log of its updates,
 * which is made one update without the deleted text soon after a deletion.
 * Used by both sides, who joins a session and who holds one.
 */
import * as Y from "yjs";
import type { Environment, Timer } from "./environment.ts";
import { SessionError } from "./errors.ts";
import type { SessionStorage } from "./storage.ts";

/** Deleted text leaves the offline copy this long after the last deletion. */
const COMPACT_AFTER = 1_500;
/** After a new receipt or list, which replaces an old one: that is no text, and comes with every save */
const COMPACT_NOTES_AFTER = 30_000;
/** So many stored updates are made one when the session is opened */
const LONG_LOG = 200;

export type CopyStorage = Pick<SessionStorage, "load" | "append" | "compact">;

export interface CopyOptions {
    env: Environment;
    id: string;
    doc: Y.Doc;
    storage: CopyStorage;
    /** Whether a part of the document has no text of files in it */
    isNote: (type: unknown) => boolean;
    /** The storage has no such session any more: forgotten or revoked in another tab */
    onGone: () => void;
    onError: (error: SessionError) => void;
}

/** Origin of what comes out of the offline copy */
export const COPY = Symbol("offline copy");

export class OfflineCopy {
    private storing: Promise<void> = Promise.resolve();
    /** Something could not be stored, so the copy lacks it until the next compaction */
    private incomplete = false;
    private compacting: Timer = null;
    private ended: "kept" | "deleted" | null = null;

    constructor(private readonly options: CopyOptions) {}

    /** Puts what is stored into the document, and from then on stores what is new in it */
    async open(): Promise<void> {
        const { doc, storage, id } = this.options;
        const updates = await storage.load(id);
        let damaged = false;
        for (const update of updates) {
            try {
                Y.decodeUpdate(update);
                Y.applyUpdate(doc, update, COPY);
            } catch {
                // The other devices have it, if it was ever sent
                damaged = true;
            }
        }
        doc.on("update", this.onUpdate);
        doc.on("afterTransaction", this.onTransaction);
        if (damaged || updates.length > LONG_LOG) {
            this.compactSoon();
        }
    }

    /** Whether all changes until now are in the copy */
    async stored(): Promise<boolean> {
        await this.storing;
        return !this.incomplete && !this.ended;
    }

    /** Cleans the copy now instead of soon */
    async flush(): Promise<void> {
        if (this.compacting !== null) {
            this.compact();
        }
        await this.storing;
    }

    /**
     * Nothing is stored after this. The copy is cleaned a last time if it is to be
     * kept; else the caller deletes it, and what was still waiting is dropped.
     */
    end(keep: boolean): Promise<void> {
        const { doc, env } = this.options;
        doc.off("update", this.onUpdate);
        doc.off("afterTransaction", this.onTransaction);
        const clean = this.compacting !== null;
        env.clearTimeout(this.compacting);
        this.compacting = null;
        this.ended = keep ? "kept" : "deleted";
        if (keep && (clean || this.incomplete)) {
            this.compactNow();
        }
        return this.storing;
    }

    private readonly onUpdate = (update: Uint8Array, origin: unknown) => {
        if (origin !== COPY) {
            this.store(() => this.options.storage.append(this.options.id, update));
        }
    };

    private readonly onTransaction = (transaction: Y.Transaction) => {
        if (!transaction.deleteSet.clients.size) {
            return;
        }
        if (![...transaction.changed.keys()].every((type) => this.options.isNote(type))) {
            this.compactSoon();
        } else if (this.compacting === null) {
            this.compactSoon(COMPACT_NOTES_AFTER);
        }
    };

    private compactSoon(after = COMPACT_AFTER) {
        const { env } = this.options;
        env.clearTimeout(this.compacting);
        this.compacting = env.setTimeout(() => this.compact(), after);
    }

    private compact() {
        this.options.env.clearTimeout(this.compacting);
        this.compacting = null;
        this.compactNow();
    }

    /** What another tab stored is kept; what could not be stored before gets another chance. */
    private compactNow() {
        const { storage, id, doc } = this.options;
        this.store(async () => {
            const found = await storage.compact(id, (updates) => cleanUpdate([...updates, Y.encodeStateAsUpdate(doc)]));
            this.incomplete = false;
            return found;
        });
    }

    private store(work: () => Promise<boolean>) {
        this.storing = this.storing.then(async () => {
            if (this.ended === "deleted") {
                return;
            }
            try {
                if (!await work() && !this.ended) {
                    this.options.onGone();
                }
            } catch {
                const known = this.incomplete;
                this.incomplete = true;
                if (!known) {
                    this.options.onError(new SessionError("storage", "Changes could not be stored on this device"));
                }
            }
        });
    }
}

/**
 * All updates as one, without the text that was deleted. The document in use can
 * still have it, for undo; a fresh one lets go of it.
 */
export function cleanUpdate(updates: Uint8Array[]): Uint8Array {
    const doc = new Y.Doc();
    try {
        for (const update of updates) {
            try {
                Y.decodeUpdate(update);
            } catch {
                continue;
            }
            Y.applyUpdate(doc, update);
        }
        return Y.encodeStateAsUpdate(doc);
    } finally {
        doc.destroy();
    }
}
