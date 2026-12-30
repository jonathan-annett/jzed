/**
 * Joining a session: the joiner's side of pairing (the session protocol, section 7).
 *
 * The link is a secret: whoever has it can take part in the pairing. It is never
 * put into an error, an event or the console. What pairing proves is one-sided:
 * the holder's user sees that our request comes from this device; we learn only
 * that the other side had the link too. So the names in the result are to be
 * shown to the user, and everything from the session is a stranger's.
 */
import {
    agreeKey, commitment, createCode, createPairingKeys, fromBase64Url, fromUtf8, importKey, isKeyText, isRoomId,
    seal, unseal, utf8, type PairingKeys
} from "./crypto.ts";
import type { Environment, SocketLike, Timer } from "./environment.ts";
import { SOCKET_OPEN } from "./environment.ts";
import { SessionError } from "./errors.ts";
import { readRelayMessage, relayOrigin, REVOKED_CODE, roomAddress } from "./relay.ts";
import { label } from "./untrusted.ts";

export interface PairingLink {
    /** Origin of the relay, one of those allowed */
    relay: string;
    room: string;
    /** Cannot be exported, so that a link that was read is no secret to leak */
    key: CryptoKey;
}

/** The session as the holder handed it over, checked. */
export interface SessionTicket {
    id: string;
    key: CryptoKey;
    relay: string;
    /** Name of the folder. Chosen by the other side: text only */
    name: string;
    /** Description of the holder's device. Chosen by the other side: text only */
    device: string;
    /** Nothing of this session may be stored */
    ephemeral: boolean;
}

export type PairingOutcome =
    | { outcome: "approved"; session: SessionTicket }
    /** The holder's user said no, or typed the code wrong too often. `reason` is the holder's text */
    | { outcome: "rejected"; reason: string }
    /** Another device used the link too, so nobody is let in */
    | { outcome: "second-device" }
    /** The link was used or cancelled before */
    | { outcome: "revoked" }
    /** Nobody approved in time. The holder may simply have gone: the relay does not tell */
    | { outcome: "timed-out" }
    | { outcome: "cancelled" }
    /** No connection, or it was lost. Pairing does not reconnect: start again with a new link */
    | { outcome: "unreachable"; wasConnected: boolean }
    /** Approved, but what came is not a session, or it could not be stored */
    | { outcome: "failed"; error: SessionError };

export interface PairingOptions {
    /** Shown to the holder's user, such as `Linux · jzed`. Without personal data */
    device: string;
    /** Time for the whole pairing; the protocol has no limit of its own */
    timeout?: number;
    /** The relay knows us; the hello was sent. The code need not be shown before */
    onWaiting?: () => void;
    /**
     * Keeps the session before the holder is told that it arrived. When it
     * fails, the holder is not told, and says to pair again.
     */
    keep?: (session: SessionTicket) => Promise<unknown>;
    /** Undoes `keep` when the attempt ended while it was at work */
    discard?: (session: SessionTicket) => Promise<unknown>;
}

export interface Pairing {
    /** Four digits for the user to type on the holder */
    readonly code: string;
    /** Never rejects */
    readonly result: Promise<PairingOutcome>;
    cancel(): void;
}

const DEFAULT_TIMEOUT = 5 * 60_000;
/** The holder's wish that the connection stays for a moment after `ack` */
const CLOSE_DELAY = 300;
/** An approval is below 1 KB; this leaves room for long names */
const MAX_PAIRING_FRAME = 64 * 1024;

/**
 * Reads a link that was scanned or pasted. `relays` lists the origins that may
 * be contacted; any other host is refused, however good the rest looks.
 */
export async function readPairingLink(env: Environment, text: string, relays: readonly string[]): Promise<PairingLink> {
    let url: URL;
    try {
        url = new URL(text.trim());
    } catch {
        // Not passed on: the original error quotes the text
        throw new SessionError("bad-link", "Not a pairing link");
    }
    const room = /^\/pair\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    if (room === undefined || url.username || url.password) {
        throw new SessionError("bad-link", "Not a pairing link");
    }
    if (!relays.some((relay) => relayOrigin(relay) === url.origin)) {
        throw new SessionError("unknown-relay", "The link is for a server that is not known here");
    }
    const key = url.hash.slice(1);
    if (!isRoomId(room) || !isKeyText(key)) {
        throw new SessionError("bad-link", "The pairing link is incomplete");
    }
    return { relay: url.origin, room, key: await importKey(env.crypto, key) };
}

/**
 * Checks the sealed record of 7.4. Ids and keys must have their form and
 * `ephemeral` must be a boolean; names are cut and cleaned, since a strange name
 * is no reason to refuse a session. Unknown members are left out.
 */
export async function readTicket(env: Environment, text: string | null, relay: string): Promise<SessionTicket> {
    let value: { record?: { id?: unknown; key?: unknown; name?: unknown; device?: unknown }; ephemeral?: unknown } | null = null;
    try {
        value = JSON.parse(text ?? "");
    } catch {
        // Answered below, without the text: it has the key in it
    }
    const record = value?.record;
    if (!record || !isRoomId(record.id) || !isKeyText(record.key) || typeof value?.ephemeral !== "boolean" ||
        typeof record.name !== "string" || typeof record.device !== "string") {
        throw new SessionError("bad-record", "The other device sent something that is not a session");
    }
    return {
        id: record.id,
        key: await importKey(env.crypto, record.key),
        relay,
        name: label(record.name) || "Unnamed",
        device: label(record.device),
        ephemeral: value.ephemeral
    };
}

/** Begins one attempt: one key pair, one code, one `hello`. */
export async function startPairing(env: Environment, link: PairingLink, options: PairingOptions): Promise<Pairing> {
    const keys = await createPairingKeys(env.crypto);
    const code = createCode(env.crypto);
    // Extra members are ignored by version 1: `v`, the highest version spoken
    // here, would go into this message (the session protocol, section 10.2, item 2).
    const hello = {
        t: "hello", pub: keys.pub, commit: await commitment(env.crypto, code, keys.pub), device: label(options.device, 60)
    };
    const attempt = new Attempt(env, link, keys, hello, options);
    return { code, result: attempt.result, cancel: () => attempt.finish({ outcome: "cancelled" }) };
}

class Attempt {
    readonly result: Promise<PairingOutcome>;
    private resolve!: (outcome: PairingOutcome) => void;
    private done = false;
    private connected = false;
    /** Somebody else was in the room as a joiner */
    private otherJoiner = false;
    private socket: SocketLike | null = null;
    private readonly timer: Timer;
    /** What arrived is handled in the order in which it came, the end included */
    private queue: Promise<void> = Promise.resolve();
    private sending: Promise<void> = Promise.resolve();

    constructor(
        private readonly env: Environment, private readonly link: PairingLink, private readonly keys: PairingKeys,
        private readonly hello: object, private readonly options: PairingOptions
    ) {
        this.result = new Promise((resolve) => this.resolve = resolve);
        this.timer = env.setTimeout(() => this.finish({ outcome: "timed-out" }), options.timeout ?? DEFAULT_TIMEOUT);
        let socket: SocketLike;
        try {
            socket = new env.WebSocket(roomAddress(link.relay, link.room, "phone"));
        } catch {
            this.finish({ outcome: "unreachable", wasConnected: false });
            return;
        }
        this.socket = socket;
        socket.binaryType = "arraybuffer";
        socket.onopen = () => {
            this.connected = true;
            void this.send(this.hello).then(() => {
                if (!this.done) {
                    this.options.onWaiting?.();
                }
            });
        };
        socket.onmessage = ({ data }: { data: unknown }) => this.enqueue(() => this.receive(data));
        socket.onclose = ({ code }: { code?: number }) => this.enqueue(async () => {
            this.finish(code === REVOKED_CODE ? this.revoked() : { outcome: "unreachable", wasConnected: this.connected });
        });
        socket.onerror = () => {};
    }

    finish(outcome: PairingOutcome, closeAfter = 0) {
        if (this.done) {
            return;
        }
        this.done = true;
        this.env.clearTimeout(this.timer);
        const { socket } = this;
        if (closeAfter) {
            this.env.setTimeout(() => socket?.close(), closeAfter);
        } else {
            socket?.close();
        }
        this.resolve(outcome);
    }

    private enqueue(work: () => Promise<void>) {
        this.queue = this.queue.then(() => this.done ? undefined : work()).catch(() => {
            this.finish({ outcome: "failed", error: new SessionError("bad-record", "Pairing failed") });
        });
    }

    private send(message: object): Promise<void> {
        this.sending = this.sending.then(async () => {
            const frame = await seal(this.env.crypto, this.link.key, utf8(JSON.stringify(message)));
            if (this.socket?.readyState === SOCKET_OPEN) {
                this.socket.send(frame);
            }
        });
        return this.sending;
    }

    /** The holder revokes the room after a second device, before or after its text arrives */
    private revoked(): PairingOutcome {
        return { outcome: this.otherJoiner ? "second-device" : "revoked" };
    }

    private async receive(data: unknown) {
        if (typeof data === "string") {
            const message = readRelayMessage(data);
            if (message?.t === "revoked") {
                // The close can follow ten seconds later
                this.finish(this.revoked());
            } else if (message?.t === "join" && message.role === "desktop") {
                await this.send(this.hello);
            } else if (message?.t === "join" || message?.t === "peers" && message.peers.includes("phone")) {
                this.otherJoiner = true;
            }
        } else if (data instanceof ArrayBuffer && data.byteLength <= MAX_PAIRING_FRAME) {
            const plain = await unseal(this.env.crypto, this.link.key, new Uint8Array(data));
            const text = plain && fromUtf8(plain);
            if (text !== null && !this.done) {
                await this.handle(text);
            }
        }
    }

    private async handle(text: string) {
        let message: { t?: unknown; to?: unknown; pub?: unknown; box?: unknown; reason?: unknown } | null;
        try {
            message = JSON.parse(text);
        } catch {
            return;
        }
        if (message?.t === "hello" && typeof message.pub === "string" && message.pub !== this.keys.pub) {
            // The holder stops when it sees two. Not waiting for that is safer:
            // an approval may be under way already (11, 15), and somebody else
            // has the link.
            this.finish({ outcome: "second-device" });
        } else if (message?.t === "rejected") {
            this.finish(this.otherJoiner ? { outcome: "second-device" } : { outcome: "rejected", reason: label(message.reason, 300) });
        } else if (message?.t === "approved" && message.to === this.keys.pub) {
            const key = await agreeKey(this.env.crypto, this.keys.privateKey, message.pub);
            const box = typeof message.box === "string" ? fromBase64Url(message.box) : null;
            const plain = key && box && await unseal(this.env.crypto, key, box);
            // One that does not open is not from the holder that has our hello
            if (plain && !this.done) {
                await this.approved(plain);
            }
        }
    }

    private async approved(plain: Uint8Array) {
        try {
            const session = await readTicket(this.env, fromUtf8(plain), this.link.relay);
            plain.fill(0);
            if (this.done) {
                return;
            }
            await this.options.keep?.(session);
            if (this.done) {
                // Cancelled, or out of time, while it was being kept
                await this.options.discard?.(session);
                return;
            }
            await this.send({ t: "ack", pub: this.keys.pub });
            this.finish({ outcome: "approved", session }, CLOSE_DELAY);
        } catch (error) {
            this.finish({
                outcome: "failed",
                error: error instanceof SessionError ? error : new SessionError("storage", "The session could not be stored")
            });
        }
    }
}
