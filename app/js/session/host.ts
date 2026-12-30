/**
 * Holding sessions: the entrance to the holder's side of the protocol
 * for shared sessions. `index.ts` is that of the joiner's side.
 *
 * ONE FILE OF THE EDITOR LOADS THIS, `app/js/fs/session_hosting.ts`, and a unit test
 * sees to it (`unit/session_host_reach.test.ts`): whoever joins a held session gets
 * the keyboard for the folder. A guest reads the names and sizes of its files
 * and every text file in it, without the holder being asked, and changes them
 * on disk; only the closed names are kept from it. So nothing else may be able
 * to start holding.
 */
import * as Y from "yjs";
import { claimOf, importKey, randomText } from "./crypto.ts";
import { environment, type Environment } from "./environment.ts";
import { SessionError } from "./errors.ts";
import { HeldSession, type HoldingContext, type HoldingLock, type HoldingOptions } from "./held_session.ts";
import { webLocks, type HostLocks } from "./host_lock.ts";
import { openSecrets, sealSecrets, type HostRecord, type HostStorage } from "./host_storage.ts";
import { relayOrigin } from "./relay.ts";
import { revokeRoom } from "./relay_revoke.ts";
import { wellFormed } from "./text_change.ts";
import { label } from "./untrusted.ts";

export { HeldSession, type HoldingEnd, type HoldingEvents, type HoldingOptions } from "./held_session.ts";
export type { FailureCode, HostNotice, Unsaved } from "./host_files.ts";
export type { FoundFile, HostFolder } from "./host_folder.ts";
export { webLocks, type HostLocks } from "./host_lock.ts";
export { MAX_ATTEMPTS, type CodeAnswer, type Invitation, type InvitationOptions, type InvitationOutcome } from "./host_pairing.ts";
export { textEdits, wellFormed } from "./text_change.ts";
export { undoManager } from "./undo.ts";
export { HOST_FEATURES } from "./host_share.ts";
export { HOST_DATABASE, IndexedDbHostStorage, MemoryHostStorage, type HostRecord, type HostStorage } from "./host_storage.ts";

export interface SessionHostOptions {
    /** Origin of the relay for new sessions */
    relay: string;
    storage: HostStorage;
    locks?: HostLocks;
    env?: Partial<Environment>;
}

/** What may be shown of a held session. No key and no secret is in it */
export interface HeldSummary {
    id: string;
    project: string;
    relay: string;
    created: number;
}

/** Kept apart from the session, which is handed to the editor: the record has the secrets in it, sealed */
const contexts = new WeakMap<HeldSession, HoldingContext>();

export class SessionHost {
    private readonly env: Environment;
    private readonly relay: string;
    private readonly storage: HostStorage;
    private readonly locks: HostLocks;

    constructor({ relay, storage, locks, env }: SessionHostOptions) {
        this.env = environment(env);
        this.relay = relayOrigin(relay);
        this.storage = storage;
        this.locks = locks ?? webLocks();
    }

    /** Sessions of this browser, being held or not */
    async sessions(): Promise<HeldSummary[]> {
        return (await this.storage.records()).map(({ id, project, relay, created }) => ({ id, project, relay, created }));
    }

    /**
     * Holds the session of a project, which is made the first time. Nobody can join
     * before `HeldSession.invite`; those who joined before are there again.
     *
     * `project` names the folder in this browser and stays here. Only one tab can
     * hold it: `held-elsewhere` for every other. Only a folder on this device can
     * be held (`cannot-host`), and not if it is trusted and has extensions
     * (`has-extensions`).
     */
    async hold(project: string, options: HoldingOptions): Promise<HeldSession> {
        if (!/^local:[A-Za-z0-9-]+$/.test(project)) {
            throw new SessionError("cannot-host", "Only a folder on this device can be shared");
        }
        const lock = await this.lock(project);
        try {
            const refusal = await options.folder.refusal();
            if (refusal) {
                throw new SessionError(refusal, "A trusted folder with extensions of its own cannot be shared");
            }
            const record = (await this.storage.records()).find((found) => found.project === project) ?? await this.create(project);
            if (record.relay !== this.relay) {
                throw new SessionError("unknown-relay", "The session is on a server that is no longer used here");
            }
            return await this.open({ env: this.env, record, storage: this.storage, options, lock });
        } catch (error) {
            lock.release();
            throw error;
        }
    }

    /**
     * Ends the session for everybody: the relay closes the room for good, and the
     * other devices delete their copies when they hear of it. The files stay.
     *
     * Rejects, and nothing has changed, with `unreachable` without a connection, and
     * with `unsaved` if a text is not on the disk and `lose` is not true.
     */
    async revoke(held: HeldSession, { lose = false } = {}): Promise<void> {
        if ((await held.flush()).length && !lose) {
            throw new SessionError("unsaved", "Some texts of the session are not on the disk");
        }
        await this.closeRoom(held);
        const { unsaved } = await held.finish();
        if (unsaved.length && !lose) {
            // Something came at the last moment. The copy stays, so it can be held and saved later
            throw new SessionError("unsaved", "The session has ended, but some of its last changes could not be saved");
        }
        await this.storage.remove(contexts.get(held)!.record.id);
    }

    /**
     * Shuts out every device that ever joined: the session ends as with `revoke`,
     * and the files go on in a new one with another key, to which nobody has been
     * invited. The lock is not given away in between.
     */
    async unpair(held: HeldSession): Promise<HeldSession> {
        const context = contexts.get(held)!;
        const { lock, record: old } = context;
        await this.closeRoom(held);
        lock.passOn = true;
        try {
            const { seed } = await held.finish();
            const record = await this.newRecord(old.project);
            await this.storage.keep(record, { id: old.id, seed });
            lock.passOn = false;
            return await this.open({ ...context, record });
        } catch (error) {
            lock.release();
            throw error;
        }
    }

    /**
     * Files of a session that is not being held whose text was never written to the
     * disk. It goes with the session.
     */
    async unwritten(id: string): Promise<string[]> {
        const doc = new Y.Doc();
        for (const update of await this.storage.load(id)) {
            Y.applyUpdate(doc, update);
        }
        const bases = await this.storage.bases(id);
        const paths = [...doc.getMap("files")].filter(([path, text]) => text instanceof Y.Text && wellFormed(text.toString()) !== bases.get(path))
            .map(([path]) => label(path));
        doc.destroy();
        return paths.sort();
    }

    /**
     * Ends a session that is not being held, such as one whose folder is gone. False
     * if the relay could not be reached: it stays, then. With `onlyHere` nobody is
     * told, and the others can go on among themselves.
     */
    async forget(id: string, { onlyHere = false } = {}): Promise<boolean> {
        const record = (await this.storage.records()).find((found) => found.id === id);
        if (!record) {
            return true;
        }
        const lock = await this.lock(record.project);
        try {
            if (!onlyHere) {
                const { owner } = await openSecrets(this.env.crypto, record);
                if (!await revokeRoom(this.env, record.relay, record.id, owner)) {
                    return false;
                }
            }
            await this.storage.remove(id);
            return true;
        } finally {
            lock.release();
        }
    }

    /** Rejects if the relay does not say that it is closed. The session goes on, then */
    private async closeRoom(held: HeldSession) {
        const { record } = contexts.get(held)!;
        const { owner } = await openSecrets(this.env.crypto, record);
        held.expectRevocation(true);
        if (!await revokeRoom(this.env, record.relay, record.id, owner) && !held.roomClosed) {
            held.expectRevocation(false);
            throw new SessionError("unreachable", "The relay server could not be reached, so the session goes on");
        }
    }

    private async lock(project: string): Promise<HoldingLock> {
        const lock: HoldingLock = { lost: false, onLost: null, passOn: false, release: () => {} };
        const release = await this.locks.take("jzed-hold:" + project, () => {
            lock.lost = true;
            lock.onLost?.();
        });
        if (!release) {
            throw new SessionError("held-elsewhere", "Another tab holds the session of this project");
        }
        lock.release = release;
        return lock;
    }

    private async open(context: HoldingContext): Promise<HeldSession> {
        const held = await HeldSession.open(context);
        contexts.set(held, context);
        return held;
    }

    private async create(project: string): Promise<HostRecord> {
        const record = await this.newRecord(project);
        await this.storage.keep(record);
        return record;
    }

    private async newRecord(project: string): Promise<HostRecord> {
        const { crypto, now } = this.env;
        const secrets = { key: randomText(crypto, 32), owner: randomText(crypto, 32) };
        return {
            id: randomText(crypto, 16), relay: this.relay, project, created: now(),
            key: await importKey(crypto, secrets.key), claim: await claimOf(crypto, secrets.owner), ...await sealSecrets(crypto, secrets)
        };
    }
}
