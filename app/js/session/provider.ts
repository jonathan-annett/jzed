/**
 * Keeps a Yjs document equal with the other devices of a session, through the
 * relay (the session protocol, sections 3 to 6, 8 and 9).
 *
 * Changes made without a connection are not queued: they are in the document,
 * and the exchange at the start of each connection brings both sides together.
 */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { messageYjsSyncStep1, messageYjsSyncStep2, messageYjsUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import type { Awareness } from "./awareness.ts";
import { FRAME_OVERHEAD, seal, toBase64Url, unseal, type Bytes } from "./crypto.ts";
import { SOCKET_OPEN, type Environment, type SocketLike, type Timer } from "./environment.ts";
import { SessionError } from "./errors.ts";
import type { Emitter } from "./events.ts";
import { ALL_PERMISSIONS, type Participant } from "./participants.ts";
import { isWireRole, MAX_FRAME, readRelayMessage, REVOKED_CODE, roomAddress, TOO_LARGE_CODE, type WireRole } from "./relay.ts";
import type { ConnectionState, SessionEvents } from "./session_events.ts";
import { splitUpdate } from "./split_update.ts";

/**
 * First number of a message. 2 is a signal for direct connections, which this
 * client does not support and so ignores, as it does every other kind. Additions
 * begin at 16 (section 10).
 */
const KIND_SYNC = 0;
const KIND_PRESENCE = 1;
/** Name, file and cursor of the sender. Sent to every holder: those that do not know it ignore it */
const KIND_AWARENESS = 16;

const TICK = 5_000;
const PING_EVERY = 25_000;
const DEAD_AFTER = 60_000;
const CONNECT_WITHIN = 20_000;
const PRESENCE_EVERY = 20_000;
const PRESENCE_LASTS = 50_000;
const RETRY_FIRST = 500;
const RETRY_LONGEST = 10_000;
/** A connection that lasted this long was a good one, so the next wait is short */
const GOOD_CONNECTION = 5_000;
const ASK_AGAIN_LONGEST = 60_000;
/**
 * A last change that got lost leaves no trace here. One can be lost on the way
 * when devices use direct connections (section 11, 14). So a step 1 is sent
 * now and then without a reason; without changes the answers are a few bytes.
 */
const ASK_ANYWAY_EVERY = 60_000;
/**
 * An update over this goes in several messages, as aceedit's do. Far below the
 * relay's limit, and small enough that something arrives on a slow connection.
 */
export const MAX_UPDATE = 4 * 1024 * 1024;
/** More devices are not kept apart */
const MAX_OTHERS = 64;
const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The holder came and went this often without an answer (section 11, 3) */
const LOST_HOLDERS = 3;

export interface ProviderOptions {
    env: Environment;
    relay: string;
    id: string;
    key: CryptoKey;
    doc: Y.Doc;
    events: Emitter<SessionEvents>;
    /** Called once, straight away, before anything else happens */
    onRevoked: () => void;
    awareness: () => Pick<Awareness, "greet" | "alone" | "left" | "tick" | "receive">;
    /** `phone` for everybody who is not the holder */
    role?: WireRole;
    /** Holder only: the hash of the secret with which the room can be closed for good */
    claim?: string;
    /** After something of others was taken into the document, or is waiting there for what is missing */
    onApplied?: () => void;
    maxFrame?: number;
    /** For tests */
    maxUpdate?: number;
}

export class SessionProvider {
    state: ConnectionState = "connecting";
    /** Names this opened session in presence */
    readonly clientId: string;
    private readonly role: WireRole;
    private readonly maxFrame: number;
    private socket: SocketLike | null = null;
    private opened = false;
    private attempts = 0;
    private connectedAt = 0;
    private heardAt = 0;
    private pingAt = 0;
    private presenceAt = 0;
    private retry: Timer = null;
    private ticking: Timer = null;
    private sending: Promise<void> = Promise.resolve();
    private receiving: Promise<void> = Promise.resolve();
    /** Whom the relay lists, by role */
    private listed: Record<WireRole, number> = { desktop: 0, phone: 0 };
    /** When a role was last heard of or newly listed */
    private seen: Record<WireRole, number> = { desktop: -Infinity, phone: -Infinity };
    private others = new Map<string, { role: WireRole; at: number }>();
    private shown = "";
    /** What another device has and we do not, found in its state vector */
    private lacking = new Map<number, number>();
    private askedAt = 0;
    private askAgainAt = 0;
    private askAgainAfter = TICK;
    private lostHolders = 0;
    private tooLargeSaid = false;
    /** The last message of `Awareness`, encrypted in advance */
    private last: { socket: SocketLike; frame: Bytes } | null = null;

    constructor(private readonly options: ProviderOptions) {
        this.clientId = toBase64Url(options.env.crypto.getRandomValues(new Uint8Array(9)));
        this.role = options.role ?? "phone";
        this.maxFrame = options.maxFrame ?? MAX_FRAME;
        options.doc.on("update", this.onUpdate);
    }

    start() {
        this.connect();
        this.ticking = this.options.env.setTimeout(this.tick, TICK);
    }

    /** For a page that is told that the network is back, or that becomes visible. */
    reconnectNow() {
        if (this.state === "offline") {
            this.connect();
        }
    }

    /** Whether somebody with that role is there: listed by the relay, and heard of lately. */
    isPresent(role: WireRole): boolean {
        return this.listed[role] > 0 && this.options.env.now() - this.seen[role] < PRESENCE_LASTS;
    }

    /** Those heard of lately. Not a count of people: who left stays for up to 50 s. */
    participants(): Participant[] {
        return [...this.others]
            .filter(([, { role, at }]) => this.listed[role] > 0 && this.options.env.now() - at < PRESENCE_LASTS)
            .map(([clientId, { role }]) => ({ clientId, role, kind: null, permissions: ALL_PERMISSIONS }));
    }

    /** Ends the connection for good, after what was changed before is sent. */
    async close() {
        if (this.state !== "ended") {
            const { socket } = this;
            this.stop(false);
            await this.sending;
            socket?.close();
        }
    }

    // ---- connection ----------------------------------------------------------

    private connect() {
        const { env, relay, id } = this.options;
        env.clearTimeout(this.retry);
        this.setState("connecting");
        this.connectedAt = this.heardAt = env.now();
        this.opened = false;
        let socket: SocketLike;
        try {
            socket = new env.WebSocket(roomAddress(relay, id, this.role));
        } catch {
            this.lost();
            return;
        }
        this.socket = socket;
        socket.binaryType = "arraybuffer";
        socket.onopen = () => {
            this.opened = true;
            this.connectedAt = this.heardAt = this.pingAt = env.now();
            if (this.options.claim) {
                // Before anybody can be told of the room: the first claim counts, and it is not answered
                socket.send(JSON.stringify({ t: "claim", h: this.options.claim }));
            }
            this.setState("syncing");
            this.greet();
        };
        socket.onmessage = ({ data }: { data: unknown }) => {
            this.heardAt = env.now();
            if (typeof data === "string") {
                this.onRelayMessage(data);
            } else if (data instanceof ArrayBuffer) {
                this.receiving = this.receiving.then(() => this.receive(socket, new Uint8Array(data)));
            }
        };
        socket.onclose = ({ code }: { code?: number }) => {
            if (code === REVOKED_CODE) {
                this.revoked();
                return;
            }
            if (code === TOO_LARGE_CODE) {
                this.sayTooLarge();
            }
            this.lost(code === TOO_LARGE_CODE);
        };
        socket.onerror = () => {};
    }

    /** Lets go of the connection, so that nothing more of it is heard */
    private drop() {
        const { socket } = this;
        this.socket = null;
        if (socket) {
            socket.onopen = socket.onmessage = socket.onclose = null;
        }
        return socket;
    }

    private lost(ourFault = false) {
        const { env } = this.options;
        const good = this.opened && !ourFault && (this.state === "synced" || env.now() - this.connectedAt >= GOOD_CONNECTION);
        this.drop();
        this.listed = { desktop: 0, phone: 0 };
        this.attempts = good ? 0 : this.attempts + 1;
        const wait = Math.min(RETRY_LONGEST, RETRY_FIRST * 2 ** Math.max(0, this.attempts - 1));
        const [random] = env.crypto.getRandomValues(new Uint32Array(1));
        this.retry = env.setTimeout(() => this.connect(), wait * (0.75 + random! / 2 ** 33));
        this.setState("offline");
        this.options.awareness().alone(false);
        this.participantsChanged();
    }

    private stop(close = true) {
        const { env, doc } = this.options;
        const socket = this.drop();
        if (close) {
            socket?.close();
        }
        env.clearTimeout(this.retry);
        env.clearTimeout(this.ticking);
        doc.off("update", this.onUpdate);
        this.listed = { desktop: 0, phone: 0 };
        this.setState("ended");
    }

    private revoked() {
        if (this.state !== "ended") {
            this.stop();
            this.options.onRevoked();
        }
    }

    private setState(state: ConnectionState) {
        if (this.state !== state) {
            this.state = state;
            this.options.events.emit("state", state);
        }
    }

    private readonly tick = () => {
        const { env } = this.options;
        const now = env.now();
        this.ticking = env.setTimeout(this.tick, TICK);
        if (this.socket && now - this.heardAt > (this.opened ? DEAD_AFTER : CONNECT_WITHIN)) {
            // Its close event could take minutes
            this.socket.close();
            this.lost();
        } else if (this.socket && this.opened) {
            if (now - this.pingAt >= PING_EVERY) {
                this.pingAt = now;
                this.socket.send("ping");
            }
            if (now - this.presenceAt >= PRESENCE_EVERY) {
                this.sendPresence();
            }
            this.askAgain(now);
        }
        this.options.awareness().tick(now);
        this.participantsChanged();
    };

    // ---- what the relay says ---------------------------------------------------

    private onRelayMessage(text: string) {
        const message = readRelayMessage(text);
        switch (message?.t) {
            case "revoked":
                // The close with 4001 may come ten seconds later
                this.revoked();
                return;
            case "peers":
                this.listed = { desktop: 0, phone: 0 };
                for (const role of message.peers) {
                    this.arrived(role);
                }
                break;
            case "join":
                this.arrived(message.role);
                this.greet();
                break;
            case "leave":
                this.listed[message.role] = Math.max(0, this.listed[message.role] - 1);
                // The relay does not say who left. When nobody of a role is there any more, it is known
                if (!this.listed.desktop && !this.listed.phone) {
                    this.options.awareness().alone(true);
                } else if (!this.listed[message.role]) {
                    for (const [clientId, { role }] of this.others) {
                        if (role === message.role) {
                            this.options.awareness().left(clientId);
                        }
                    }
                }
                if (message.role === "desktop" && this.state === "syncing" && ++this.lostHolders === LOST_HOLDERS) {
                    this.options.events.emit("error", new SessionError("cannot-sync",
                        "The other device keeps losing its connection when it sends the files. The session may be too large for a new device"));
                }
                break;
            default:
                return;
        }
        this.participantsChanged();
    }

    private arrived(role: WireRole) {
        this.listed[role]++;
        this.seen[role] = this.options.env.now();
    }

    /** Tells only what is new */
    private participantsChanged() {
        const participants = this.participants();
        const shown = JSON.stringify([this.isPresent("desktop"), this.isPresent("phone"), participants]);
        if (shown !== this.shown) {
            this.shown = shown;
            this.options.events.emit("participants", participants);
        }
    }

    // ---- sending ----------------------------------------------------------------

    private greet() {
        this.ask();
        this.sendPresence();
        this.options.awareness().greet();
    }

    private ask() {
        this.askedAt = this.options.env.now();
        this.sendSync(messageYjsSyncStep1, Y.encodeStateVector(this.options.doc));
    }

    private readonly onUpdate = (update: Uint8Array, origin: unknown) => {
        if (origin !== this) {
            this.sendUpdate(messageYjsUpdate, update);
        }
    };

    /** Step 2 comes last: only then does the other side take itself for synced */
    private sendUpdate(type: number, update: Uint8Array) {
        const parts = splitUpdate(update, this.options.maxUpdate ?? MAX_UPDATE);
        parts.forEach((part, i) => this.sendSync(i < parts.length - 1 ? messageYjsUpdate : type, part));
    }

    private sendSync(type: number, content: Uint8Array) {
        this.send((encoder) => {
            encoding.writeVarUint(encoder, KIND_SYNC);
            encoding.writeVarUint(encoder, type);
            encoding.writeVarUint8Array(encoder, content);
        });
    }

    private sendPresence() {
        this.presenceAt = this.options.env.now();
        this.send((encoder) => {
            encoding.writeVarUint(encoder, KIND_PRESENCE);
            encoding.writeVarString(encoder, this.role);
            encoding.writeVarString(encoder, this.clientId);
            // Version 2: kind, name, features and the Yjs client id would follow
        });
    }

    sendAwareness(update: Uint8Array) {
        this.send((encoder) => this.writeAwareness(encoder, update));
    }

    prepareLast(update: Uint8Array) {
        const { socket } = this;
        const encoder = encoding.createEncoder();
        this.writeAwareness(encoder, update);
        // After what is being sent, whose clock is lower
        this.sending = this.sending.then(async () => {
            const frame = await seal(this.options.env.crypto, this.options.key, encoding.toUint8Array(encoder) as Bytes);
            this.last = socket && { socket, frame };
        }).catch(() => {});
    }

    sendLast() {
        const { last } = this;
        this.last = null;
        if (last && last.socket === this.socket && last.socket.readyState === SOCKET_OPEN) {
            last.socket.send(last.frame);
        }
    }

    private writeAwareness(encoder: encoding.Encoder, update: Uint8Array) {
        encoding.writeVarUint(encoder, KIND_AWARENESS);
        encoding.writeVarString(encoder, this.clientId);
        encoding.writeVarUint8Array(encoder, update);
    }

    /** One after the other, in the order of the calls */
    private send(write: (encoder: encoding.Encoder) => void) {
        const { socket } = this;
        if (!socket || !this.opened) {
            return;
        }
        const encoder = encoding.createEncoder();
        write(encoder);
        const plain = encoding.toUint8Array(encoder) as Bytes;
        if (plain.length + FRAME_OVERHEAD > this.maxFrame) {
            // The relay would close the connection, and again after each reconnect
            this.sayTooLarge();
            return;
        }
        this.sending = this.sending.then(async () => {
            const frame = await seal(this.options.env.crypto, this.options.key, plain);
            if (socket.readyState === SOCKET_OPEN) {
                socket.send(frame);
            }
        }).catch(() => {
            // The connection broke meanwhile; its close event follows
        });
    }

    private sayTooLarge() {
        if (!this.tooLargeSaid) {
            this.tooLargeSaid = true;
            this.options.events.emit("error", new SessionError("session-too-large",
                "The changes on this device are too large to be sent to the others in one message"));
        }
    }

    // ---- receiving ----------------------------------------------------------------

    private async receive(socket: SocketLike, frame: Uint8Array) {
        const plain = await unseal(this.options.env.crypto, this.options.key, frame);
        // Of an earlier connection: the new one asks for everything again
        if (!plain || this.socket !== socket) {
            return;
        }
        try {
            const decoder = decoding.createDecoder(plain);
            switch (decoding.readVarUint(decoder)) {
                case KIND_SYNC:
                    this.onSync(decoding.readVarUint(decoder), decoding.readVarUint8Array(decoder));
                    break;
                case KIND_PRESENCE:
                    this.onPresence(decoding.readVarString(decoder), decoding.hasContent(decoder) ? decoding.readVarString(decoder) : "");
                    break;
                case KIND_AWARENESS:
                    this.onAwareness(decoding.readVarString(decoder), decoding.readVarUint8Array(decoder));
                    break;
            }
        } catch {
            // Damaged: dropped, as if it had been lost on the way
        }
    }

    private onSync(type: number, content: Uint8Array) {
        const { doc } = this.options;
        if (type === messageYjsSyncStep1) {
            const vector = Y.decodeStateVector(content);
            this.sendUpdate(messageYjsSyncStep2, Y.encodeStateAsUpdate(doc, content));
            for (const [client, clock] of vector) {
                if (clock > Y.getState(doc.store, client)) {
                    this.lacking.set(client, clock);
                }
            }
        } else if (type === messageYjsSyncStep2 || type === messageYjsUpdate) {
            // Reads all of it first: an error halfway would leave half a change
            Y.decodeUpdate(content);
            Y.applyUpdate(doc, content, this);
            this.options.onApplied?.();
            if (type === messageYjsSyncStep2) {
                this.lostHolders = 0;
                this.setState("synced");
            }
        }
    }

    private onAwareness(clientId: string, update: Uint8Array) {
        if (CLIENT_ID.test(clientId) && this.options.awareness().receive(clientId, update)) {
            // It said goodbye: no need to wait until its presence is old
            this.others.delete(clientId);
            this.participantsChanged();
        }
    }

    private onPresence(role: string, clientId: string) {
        if (!isWireRole(role)) {
            return;
        }
        const at = this.options.env.now();
        this.seen[role] = at;
        if (CLIENT_ID.test(clientId)) {
            for (const [id, other] of this.others) {
                if (at - other.at >= PRESENCE_LASTS) {
                    this.others.delete(id);
                }
            }
            if (this.others.has(clientId) || this.others.size < MAX_OTHERS) {
                this.others.set(clientId, { role, at });
            }
        }
        this.participantsChanged();
    }

    /**
     * A lost message is not repeated by anybody. It shows when Yjs holds back
     * what builds on it, or when another device names more in its step 1 than we
     * have. Then a new step 1 gets the rest, at growing intervals, since it is
     * possible that nobody who is there has it.
     */
    private askAgain(now: number) {
        const { store } = this.options.doc;
        for (const [client, clock] of this.lacking) {
            if (Y.getState(store, client) >= clock) {
                this.lacking.delete(client);
            }
        }
        if (!store.pendingStructs && !store.pendingDs && !this.lacking.size) {
            this.askAgainAt = 0;
            this.askAgainAfter = TICK;
            if (now - this.askedAt >= ASK_ANYWAY_EVERY && this.listed.desktop + this.listed.phone) {
                this.ask();
            }
        } else if (!this.askAgainAt) {
            // Seen for the first time: the rest may be on its way
            this.askAgainAt = now + 1;
        } else if (now >= this.askAgainAt) {
            this.lacking.clear();
            this.ask();
            this.askAgainAfter = Math.min(ASK_AGAIN_LONGEST, this.askAgainAfter * 2);
            this.askAgainAt = now + this.askAgainAfter;
        }
    }
}
