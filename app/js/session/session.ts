/**
 * One opened session: the document, its connection and its offline copy.
 */
import * as Y from "yjs";
import { Awareness } from "./awareness.ts";
import { SharedDocument } from "./document.ts";
import type { Environment } from "./environment.ts";
import { SessionError } from "./errors.ts";
import { Emitter } from "./events.ts";
import { SharedFolder } from "./folder.ts";
import { OfflineCopy } from "./offline_copy.ts";
import { LOCAL_PERSON, type LocalParticipant, type Participant } from "./participants.ts";
import { SessionProvider } from "./provider.ts";
import type { ConnectionState, EndReason, SessionEvents } from "./session_events.ts";
import type { SessionStorage } from "./storage.ts";

export interface SessionOptions {
    /** Who takes part on this side. Kept by this library, but for the kind, which `awareness` tells the others */
    participant?: LocalParticipant;
    maxFileBytes?: number;
    maxSessionBytes?: number;
    /** For tests */
    maxFrame?: number;
    /** For tests */
    maxUpdate?: number;
}

export interface SessionSource {
    id: string;
    relay: string;
    key: CryptoKey;
    name: string;
    device: string;
}

export class Session {
    readonly id: string;
    /** From the other side: text only */
    readonly name: string;
    /** From the other side: text only */
    readonly device: string;
    readonly files: SharedDocument;
    /** The holder's folder, as far as it tells of it */
    readonly folder: SharedFolder;
    /** Names, open files and cursors of all who tell of them. Nothing is told of this side before `awareness.show()` */
    readonly awareness: Awareness;
    /** Settles when the session has ended and its deletion, if any, is done. Never rejects */
    readonly closed: Promise<EndReason>;
    private readonly doc = new Y.Doc();
    private readonly events = new Emitter<SessionEvents>();
    private readonly provider: SessionProvider;
    private settle!: (reason: EndReason) => void;
    private endedBy: EndReason | null = null;
    /** Null for a session of which nothing may be kept */
    private readonly copy: OfflineCopy | null;

    private constructor(
        env: Environment, source: SessionSource,
        /** Null for a session of which nothing may be kept */
        private readonly storage: SessionStorage | null, options: SessionOptions
    ) {
        this.id = source.id;
        this.name = source.name;
        this.device = source.device;
        this.closed = new Promise((resolve) => this.settle = resolve);
        this.provider = new SessionProvider({
            env, relay: source.relay, id: source.id, key: source.key, doc: this.doc, events: this.events,
            maxFrame: options.maxFrame, maxUpdate: options.maxUpdate, onRevoked: () => void this.end("revoked"),
            awareness: () => this.awareness
        });
        this.files = new SharedDocument({
            doc: this.doc, events: this.events, participant: options.participant ?? LOCAL_PERSON,
            isSynced: () => this.provider.state === "synced",
            isCatchingUp: () => this.provider.state === "syncing",
            maxFileBytes: options.maxFileBytes, maxSessionBytes: options.maxSessionBytes
        });
        this.folder = new SharedFolder({
            env, doc: this.doc, events: this.events, files: this.files,
            reachesHolder: () => this.provider.state === "synced" && this.holderPresent
        });
        this.awareness = new Awareness({
            env, doc: this.doc, clientId: this.provider.clientId, kind: options.participant?.kind ?? "device",
            text: (path) => this.files.text(path),
            send: (update) => this.provider.sendAwareness(update),
            prepareLast: (update) => this.provider.prepareLast(update),
            sendLast: () => this.provider.sendLast(),
            changed: () => this.events.emit("peers", this.awareness.peers)
        });
        this.copy = storage && new OfflineCopy({
            env, id: source.id, doc: this.doc, storage, isNote: (type) => this.folder.owns(type),
            onGone: () => void this.end("forgotten"),
            onError: (error) => this.events.emit("error", error)
        });
        this.events.on("state", (state) => {
            if (state === "synced") {
                this.files.caughtUp();
                // After the first answer, so that an old holder's `true` is seen
                this.files.announce();
            }
        });
    }

    /**
     * Loads the offline copy, then connects. The files of the copy can be read as
     * soon as this resolves, whether or not there is a connection.
     */
    static async open(env: Environment, source: SessionSource, storage: SessionStorage | null, options: SessionOptions = {}): Promise<Session> {
        const session = new Session(env, source, storage, options);
        await session.copy?.open();
        session.provider.start();
        return session;
    }

    on<Name extends keyof SessionEvents>(name: Name, listener: (event: SessionEvents[Name]) => void): () => void {
        return this.events.on(name, listener);
    }

    get state(): ConnectionState {
        return this.provider.state;
    }

    /** The holder is there: only then do changes reach its disk. */
    get holderPresent(): boolean {
        return this.provider.isPresent("desktop");
    }

    get participants(): Participant[] {
        return this.provider.participants();
    }

    /**
     * The number under which Yjs records what this side inserts. New each time the
     * session is opened; never store it to use it again.
     */
    get yjsClientId(): number {
        return this.doc.clientID;
    }

    /** For a page that hears that the network is back, or that becomes visible. */
    reconnectNow() {
        this.provider.reconnectNow();
    }

    /**
     * Whether all changes until now are in the offline copy. False if they could
     * not be stored, or if nothing of this session is stored at all.
     */
    async stored(): Promise<boolean> {
        return !!await this.copy?.stored() && !this.endedBy;
    }

    /** For a page that is being hidden: cleans the copy now instead of soon. */
    async flush(): Promise<void> {
        await this.copy?.flush();
    }

    /** Closes the session on this side. It can be opened again. */
    leave(): Promise<EndReason> {
        return this.end("left");
    }

    /** Closes the session and deletes its record and the offline copy, unsent changes included. */
    forget(): Promise<EndReason> {
        return this.end("forgotten");
    }

    private end(reason: EndReason): Promise<EndReason> {
        if (this.endedBy) {
            return this.closed;
        }
        this.endedBy = reason;
        // First, as it withdraws what it has asked for: that is still sent and stored
        this.folder.end();
        this.awareness.end();
        const copied = this.copy?.end(reason === "left");
        this.files.end();
        const work = [this.provider.close()];
        if (this.storage && reason === "left") {
            work.push(copied!);
        } else if (this.storage) {
            // Not after what is still being stored: nothing may hold this up, and
            // a storage never brings back what was removed
            work.push(this.storage.remove(this.id).catch(() => {
                this.events.emit("error", new SessionError("not-deleted", "The copy on this device could not be deleted"));
            }));
        }
        this.events.emit("ended", reason);
        void Promise.all(work).then(() => {
            this.doc.destroy();
            this.settle(reason);
        });
        return this.closed;
    }
}
