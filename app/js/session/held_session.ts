/**
 * A session that this side holds: it has the files, says who may join, and is the
 * only one that writes to the folder. Made by `SessionHost` (`host.ts`), which
 * also ends it for good.
 */
import * as Y from "yjs";
import { Awareness, displayName } from "./awareness.ts";
import { textHash } from "./crypto.ts";
import { SharedDocument } from "./document.ts";
import type { Environment } from "./environment.ts";
import { SessionError } from "./errors.ts";
import { Emitter } from "./events.ts";
import type { DiskState, OpenRefusal } from "./folder.ts";
import { HostedFiles, type HostNotice, type TakenOut, type Unsaved } from "./host_files.ts";
import type { HostFolder } from "./host_folder.ts";
import { invite, type Invitation, type InvitationOptions } from "./host_pairing.ts";
import { HostShare } from "./host_share.ts";
import { openSecrets, type HostRecord, type HostSeed, type HostStorage } from "./host_storage.ts";
import { OfflineCopy } from "./offline_copy.ts";
import { LOCAL_PERSON, type Participant } from "./participants.ts";
import { SessionProvider } from "./provider.ts";
import type { ConnectionState, SessionEvents } from "./session_events.ts";
import { byteLength, label, pathProblem } from "./untrusted.ts";

/**
 * What others can send before the connection is closed. A document cannot refuse
 * a change without falling apart from the others, so this is the only limit on
 * the memory that they can fill.
 */
export const MAX_RECEIVED = 200_000_000;

export type HoldingEnd =
    /** Closed on this side. It can be held again, and the others can go on meanwhile */
    | "stopped"
    /** Ended for good: the others delete their copies */
    | "revoked"
    /**
     * Ended for good, though not from here: from another tab, or by the relay. If a
     * text is not on the disk, the copy stays until `SessionHost.forget`
     */
    | "revoked-elsewhere"
    /** The lock is gone, so another tab may be writing: this one stopped at once */
    | "lock-lost"
    /** The folder may not be shared any more (`HostFolder.refusal`): nothing is written from then on */
    | "not-allowed"
    /** The session is not in this browser's storage any more */
    | "forgotten";

export interface HoldingEvents extends Pick<SessionEvents, "state" | "participants" | "peers" | "files" | "error"> {
    /** What is not on the disk may be another: `unsaved()` */
    unsaved: null;
    /** For the user of this side */
    notice: HostNotice;
    /** Whether the folder can be written may be another: `diskState` */
    disk: null;
    /** Comes once, and last */
    ended: HoldingEnd;
}

export interface HoldingOptions {
    /** Name of the project. The others see it */
    name: string;
    /** Such as `Mac · jzed`. The others see it. Without personal data */
    device: string;
    /** False if there is no folder with a name, as for the scratch project */
    hasFolder?: boolean;
    /** The name that the others see beside the cursor. It can be changed with `awareness.show` */
    userName?: string;
    folder: HostFolder;
    /** For tests */
    maxUpdate?: number;
    maxReceived?: number;
}

export interface HoldingContext {
    env: Environment;
    record: HostRecord;
    storage: HostStorage;
    options: HoldingOptions;
    lock: HoldingLock;
}

/** The right to write, for one project */
export interface HoldingLock {
    lost: boolean;
    onLost: (() => void) | null;
    /** The next session of the project takes it over, so the one that ends does not give it back */
    passOn: boolean;
    release: () => void;
}

/** What is left of a session whose room is closed */
export interface Remains {
    /** Files whose text is nowhere else */
    unsaved: string[];
    seed: HostSeed;
}

export class HeldSession {
    /** The files for the editor of this side. It changes them as a joiner does: writing them to the disk happens here */
    readonly files: SharedDocument;
    readonly awareness: Awareness;
    /** Settles when it has ended and nothing is written any more. Never rejects */
    readonly closed: Promise<HoldingEnd>;
    private readonly doc = new Y.Doc();
    private readonly events = new Emitter<HoldingEvents>();
    private readonly provider: SessionProvider;
    private readonly copy: OfflineCopy;
    private hosted!: HostedFiles;
    private bases = new Map<string, string>();
    private readonly share: HostShare;
    private settle!: (reason: HoldingEnd) => void;
    private ending: HoldingEnd | null = null;
    private revoking = false;
    /** @internal The relay has said so */
    roomClosed = false;
    private overfull = false;
    private received = 0;
    private invitation: Promise<Invitation> | null = null;
    private folderState: DiskState = "writable";
    /** What was done to files, but is not yet in receipts and in the storage */
    private noted: Promise<unknown> = Promise.resolve();
    private remains: Remains | null = null;

    private constructor(private readonly context: HoldingContext) {
        const { env, record, options } = context;
        this.closed = new Promise((resolve) => this.settle = resolve);
        this.doc.on("update", (update: Uint8Array, origin: unknown) => {
            this.received += origin === this.provider ? update.byteLength : 0;
        });
        // Those who listen to fewer kinds of events are told of those only
        const events = this.events as unknown as Emitter<SessionEvents>;
        this.provider = new SessionProvider({
            env, relay: record.relay, id: record.id, key: record.key, doc: this.doc, events, role: "desktop", claim: record.claim,
            maxUpdate: options.maxUpdate, awareness: () => this.awareness, onApplied: () => this.weigh(),
            onRevoked: () => this.wasRevoked()
        });
        this.files = new SharedDocument({
            doc: this.doc, events, participant: LOCAL_PERSON,
            // Who has the files need not wait for anybody to know which there are
            isSynced: () => true
        });
        this.awareness = new Awareness({
            env, doc: this.doc, clientId: this.provider.clientId, kind: "device",
            text: (path) => this.files.text(path),
            send: (update) => this.provider.sendAwareness(update),
            prepareLast: (update) => this.provider.prepareLast(update),
            sendLast: () => this.provider.sendLast(),
            changed: () => this.events.emit("peers", this.awareness.peers)
        });
        this.share = new HostShare({
            env, doc: this.doc, folder: options.hasFolder === false ? null : label(options.name), device: label(options.device, 60),
            open: (path) => this.hosted.open(path, true),
            list: (age) => this.hosted.listFiles(age),
            size: (path) => this.hosted.size(path),
            pullAll: () => void this.hosted.pullAll(),
            isWatched: () => this.provider.isPresent("phone")
        });
        this.copy = new OfflineCopy({
            env, id: record.id, doc: this.doc, storage: context.storage, isNote: (type) => this.share.isNote(type),
            onGone: () => void this.end("forgotten"),
            onError: (error) => this.events.emit("error", error)
        });
    }

    /** @internal Use `SessionHost.hold`, which takes the lock first */
    static async open(context: HoldingContext): Promise<HeldSession> {
        const held = new HeldSession(context);
        await held.begin();
        return held;
    }

    private async begin() {
        const { env, record, storage, options, lock } = this.context;
        await this.copy.open();
        const bases = this.bases = await storage.bases(record.id);
        if (lock.lost) {
            void this.copy.end(false);
            throw new SessionError("held-elsewhere", "Another tab took over the session of this project");
        }
        lock.onLost = () => {
            this.hosted.halt();
            void this.end("lock-lost");
        };
        const hashed = new Map<string, string>();
        this.hosted = new HostedFiles({
            env, doc: this.doc, folder: options.folder, bases,
            refused: () => {
                this.hosted.halt();
                void this.end("not-allowed");
            },
            keepBase: (path, text) => {
                this.noted = this.noted.then(async () => {
                    // If the document could not be stored, it would come back older than the disk, and then
                    // be written over it. As unread, the file wins
                    const complete = await this.copy.stored();
                    if (this.ending !== "lock-lost") {
                        await storage.keepBase(record.id, path, complete ? text : null);
                    }
                }).catch(() => this.events.emit("error", new SessionError("storage", "Changes could not be stored on this device")));
            },
            saved: (path, text) => {
                hashed.set(path, text);
                this.share.setSize(path, byteLength(text));
                const receipt = textHash(env.crypto, text).then((hash) => {
                    // Not if something else has happened to the file meanwhile
                    if (hashed.get(path) === text) {
                        hashed.delete(path);
                        this.share.receipt(path, { state: "written", hash });
                    }
                });
                this.noted = Promise.all([this.noted, receipt]);
            },
            pending: (path) => {
                hashed.delete(path);
                this.share.receipt(path, { state: "pending" });
            },
            failed: (path, { code, message }) => {
                hashed.delete(path);
                this.share.receipt(path, { state: "failed", code, message });
            },
            dropped: (path) => {
                hashed.delete(path);
                this.share.dropReceipt(path);
            },
            access: (allowed) => {
                this.folderState = allowed ? "writable" : "lapsed";
                this.share.setDiskState(this.folderState);
                this.events.emit("disk", null);
            },
            listed: () => this.share.listChanged(),
            unsavedChanged: () => this.events.emit("unsaved", null),
            notice: (notice) => this.events.emit("notice", notice)
        });
        // The files first: what is refused is gone before anybody is told of it
        this.hosted.start();
        this.share.start();
        if (this.hosted.takenOut.some(({ path }) => path === this.doc.getMap("meta").get("active"))) {
            this.share.setActive(undefined);
        }
        const name = displayName(options.userName ?? options.device);
        this.awareness.show(() => ({ name }));
        this.provider.start();
    }

    on<Name extends keyof HoldingEvents>(name: Name, listener: (event: HoldingEvents[Name]) => void): () => void {
        return this.events.on(name, listener);
    }

    /** `syncing` lasts as long as nobody else is there */
    get state(): ConnectionState {
        return this.provider.state;
    }

    get participants(): Participant[] {
        return this.provider.participants();
    }

    /** Whether a device ever joined: only then does unpairing mean anything */
    get joined(): boolean {
        return this.doc.getMap("meta").get("phoneSeen") === true;
    }

    get diskState(): DiskState {
        return this.folderState;
    }

    /** Files that the session had and that are closed now. Known from the start, before anybody can listen */
    get takenOut(): readonly TakenOut[] {
        return this.hosted.takenOut;
    }

    /** Files whose text is in the session only, with the reason */
    unsaved(): ReadonlyMap<string, Unsaved> {
        return new Map(this.hosted.unsaved);
    }

    /**
     * The text of a file as it was last known to be on the disk, or undefined. Also
     * after the end, for an editor that goes on with the file by itself.
     */
    baseOf(path: string): string | undefined {
        return this.bases.get(path);
    }

    /** Whether all of the session is on the disk */
    get saved(): boolean {
        return this.hosted.saved;
    }

    /**
     * Shares a file of the folder, because the user here opens it. Everybody in the
     * session can read and change it from then on. Its shared text has what is on
     * the disk now, also if it was shared already.
     */
    async open(path: string): Promise<void> {
        const refusal: OpenRefusal | null = this.ending ? "failed" : await this.hosted.openCurrent(path);
        if (refusal) {
            throw new SessionError("not-shared", `The file cannot be shared: ${refusal}`, label(path));
        }
    }

    /** Tells the others which file is shown here. Devices that just joined begin with it */
    show(path: string | null): void {
        this.share.setActive(path !== null && !pathProblem(path) && this.files.has(path) ? path : undefined);
    }

    /** Makes a file again that another program removed from the disk */
    restore(path: string): void {
        this.hosted.restore(path);
    }

    /** Writes what is not on the disk yet, and tries again what failed. Returns the files that are still not there */
    async flush(): Promise<string[]> {
        await this.hosted.flush();
        await this.copy.flush();
        return [...this.hosted.unsaved.keys()];
    }

    /** For a page that hears that the network is back, or that becomes visible. */
    reconnectNow() {
        this.provider.reconnectNow();
    }

    /**
     * A link with which one device can ask to join. An earlier invitation ends, so
     * that there is never more than one that works.
     */
    invite(options?: InvitationOptions): Promise<Invitation> {
        const { env, record, options: { name, device } } = this.context;
        const earlier = this.invitation;
        const invitation = (async () => {
            (await earlier?.catch(() => null))?.cancel();
            // The room must be claimed before anybody else can get into it
            if (this.ending || this.revoking || this.provider.state !== "syncing" && this.provider.state !== "synced") {
                throw new SessionError("unreachable", "There is no connection to the relay server");
            }
            const made = await invite(env, record.relay, async () => {
                const { key } = await openSecrets(env.crypto, record);
                // As aceedit has it. The owner secret is not in it: only this side can end the session
                return JSON.stringify({ record: { id: record.id, key, name: label(name) || "Unnamed", device: label(device, 60) }, ephemeral: false });
            }, options);
            if (this.ending || this.revoking) {
                made.cancel();
            }
            return made;
        })();
        this.invitation = invitation;
        return invitation;
    }

    /** Stops holding. The session stays, for the others and for the next time. Resolves when all is written that can be */
    stop(): Promise<HoldingEnd> {
        return this.end("stopped");
    }

    // ---- for SessionHost ---------------------------------------------------------------------

    /** @internal While this side ends the session, the relay's word that it is over is no news */
    expectRevocation(expected: boolean) {
        this.revoking = expected;
        if (expected) {
            void this.invitation?.then((invitation) => invitation.cancel(), () => {});
        }
    }

    /** @internal Ends it, but for the record in the storage */
    async finish(): Promise<Remains> {
        await this.end("revoked");
        return this.remains!;
    }

    /** The files of this session in a new document, without any history and without what was asked for */
    private transplant(): HostSeed {
        const next = new Y.Doc();
        next.transact(() => {
            const files = next.getMap("files");
            const modes = next.getMap("modes");
            for (const { path } of this.files.files()) {
                files.set(path, new Y.Text(this.files.read(path)));
                const mode = this.files.mode(path);
                if (mode) {
                    modes.set(path, mode);
                }
            }
        });
        const update = Y.encodeStateAsUpdate(next);
        next.destroy();
        return { update, bases: this.bases };
    }

    private wasRevoked() {
        this.roomClosed = true;
        if (!this.revoking) {
            void this.end("revoked-elsewhere");
        }
    }

    /** After each change of others: how much they have sent, and what waits for something that is missing */
    private weigh() {
        const { store } = this.doc;
        const most = this.context.options.maxReceived ?? MAX_RECEIVED;
        const waiting = (store.pendingStructs?.update.byteLength ?? 0) + (store.pendingDs?.byteLength ?? 0);
        if (this.received + waiting > most && !this.overfull) {
            this.overfull = true;
            this.events.emit("error", new SessionError("session-too-large",
                "The other devices sent more than this one can hold. The connection was closed; what has arrived is being saved"));
            void this.provider.close();
        }
    }

    private end(reason: HoldingEnd): Promise<HoldingEnd> {
        if (this.ending) {
            return this.closed;
        }
        this.ending = reason;
        void this.finishUp(reason).catch(() => {}).then(() => {
            this.doc.destroy();
            const { lock } = this.context;
            lock.onLost = null;
            if (!lock.passOn) {
                lock.release();
            }
            this.events.emit("ended", reason);
            this.settle(reason);
        });
        return this.closed;
    }

    private async finishUp(reason: HoldingEnd) {
        void this.invitation?.then((invitation) => invitation.cancel(), () => {});
        if (reason === "lock-lost") {
            // Another tab may have the same database open: nothing is stored any more either
            void this.copy.end(false);
        } else {
            // While the others are still there to hear that it is written
            await this.hosted.flush();
            await this.noted;
        }
        this.share.stop();
        this.awareness.end();
        await this.provider.close();
        // What arrived last. Nothing happens if the lock is gone
        await this.hosted.flush();
        this.hosted.halt();
        await this.hosted.idle();
        await this.noted;
        if (reason === "revoked") {
            this.remains = { unsaved: [...this.hosted.unsaved.keys()], seed: this.transplant() };
        }
        this.files.end();
        if (reason !== "lock-lost") {
            await this.copy.end(true);
        }
        if (reason === "revoked-elsewhere" && !this.hosted.unsaved.size) {
            // Nobody can use it any more, and nothing is only in it
            await this.context.storage.remove(this.context.record.id).catch(() =>
                this.events.emit("error", new SessionError("not-deleted", "The copy on this device could not be deleted")));
        }
    }
}
