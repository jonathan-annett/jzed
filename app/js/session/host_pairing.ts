/**
 * Inviting one device: the holder's side of pairing (the session protocol, section 7).
 *
 * The link is a secret and works once. It is in `Invitation.link` and nowhere
 * else: not in an error, an event or the console. Whoever has it can ask, but
 * gets the session only if the user here types the four digits that the asking
 * device shows, and only if nobody else has asked.
 */
import {
    agreeKey, commitment, claimOf, createPairingKeys, fromUtf8, importKey, isPublicKeyText, randomText, seal, toBase64Url, unseal, utf8
} from "./crypto.ts";
import { SOCKET_OPEN, type Environment, type SocketLike, type Timer } from "./environment.ts";
import { SessionError } from "./errors.ts";
import { readRelayMessage, relayOrigin, REVOKED_CODE, roomAddress } from "./relay.ts";
import { revokeRoom } from "./relay_revoke.ts";
import { label } from "./untrusted.ts";

export type InvitationOutcome =
    /**
     * The code was right and the session was sent. `confirmed` is false if the
     * device did not say within ten seconds that it has it: it may have it all the same
     */
    | { outcome: "approved"; device: string; confirmed: boolean }
    /** A second device used the link, or the first one was reloaded: nobody was let in */
    | { outcome: "second-device" }
    | { outcome: "too-many-attempts" }
    | { outcome: "timed-out" }
    | { outcome: "cancelled" }
    /** No connection, or it was lost. An invitation does not reconnect */
    | { outcome: "unreachable"; wasConnected: boolean }
    /** The relay says that the room was closed, though not from here */
    | { outcome: "revoked" }
    | { outcome: "failed"; error: SessionError };

export type CodeAnswer =
    | "right" | "wrong"
    /** Not four digits. Not counted */
    | "malformed"
    /** No device has asked yet. Not counted */
    | "nobody"
    /** The invitation has ended, or a code is being checked */
    | "ignored";

export interface InvitationOptions {
    /** Time for the whole invitation. The link is dead afterwards */
    timeout?: number;
    /** A device has used the link and shows its code. What it calls itself is a stranger's text */
    onDevice?: (device: string) => void;
}

/** What is handed over, already as text. Asked for only when the code was right */
export type RecordSource = () => Promise<string>;

export interface Invitation {
    /**
     * For one device, once. It is the address of the relay's own pairing page, which
     * a phone can open, and exactly what jzed's dialog for joining takes.
     */
    readonly link: string;
    readonly attemptsLeft: number;
    /** What the user has read from the other device */
    enter(code: string): Promise<CodeAnswer>;
    cancel(): void;
    /** Never rejects. Whatever it is, the link no longer works */
    readonly result: Promise<InvitationOutcome>;
}

export const MAX_ATTEMPTS = 5;
const DEFAULT_TIMEOUT = 5 * 60_000;
const CONNECT_WITHIN = 20_000;
const ACK_WITHIN = 10_000;
/** So that the last message and the revocation still leave */
const CLOSE_DELAY = 300;
/** A hello is below 300 bytes */
const MAX_HELLO_FRAME = 4 * 1024;

/** Resolves when the relay has the room, so that the link works as soon as it is shown. */
export async function invite(env: Environment, relay: string, record: RecordSource, options: InvitationOptions = {}): Promise<Invitation> {
    const [room, keyText, owner] = [randomText(env.crypto, 16), randomText(env.crypto, 32), randomText(env.crypto, 32)];
    const claim = await claimOf(env.crypto, owner);
    const invitation = new Inviting(env, relayOrigin(relay), { room, owner, claim, key: await importKey(env.crypto, keyText) }, keyText, record, options);
    await invitation.ready;
    return invitation;
}

interface Hello {
    pub: string;
    commit: string;
    device: string;
}

class Inviting implements Invitation {
    readonly link: string;
    readonly result: Promise<InvitationOutcome>;
    /** The room is there and claimed, or the invitation is over */
    readonly ready: Promise<void>;
    private resolve!: (outcome: InvitationOutcome) => void;
    private isReady!: () => void;
    private done = false;
    private connected = false;
    private wrong = 0;
    private checking = false;
    private hello: Hello | null = null;
    /** Joiners that the relay has told of */
    private joiners = 0;
    /** Once it is sent, others can no longer change anything */
    private approved: Hello | null = null;
    private socket: SocketLike | null = null;
    private readonly timer: Timer;
    /** For the connection, then for the confirmation */
    private waiting: Timer;
    private receiving: Promise<void> = Promise.resolve();
    private sending: Promise<void> = Promise.resolve();

    constructor(
        private readonly env: Environment, private readonly relay: string,
        private readonly room: { room: string; key: CryptoKey; owner: string; claim: string },
        keyText: string, private readonly record: RecordSource, private readonly options: InvitationOptions
    ) {
        this.link = `${relay}/pair/${room.room}#${keyText}`;
        this.result = new Promise((resolve) => this.resolve = resolve);
        this.ready = new Promise((resolve) => this.isReady = resolve);
        this.timer = env.setTimeout(() => this.stop({ outcome: "timed-out" }, "Nobody entered the code in time."), options.timeout ?? DEFAULT_TIMEOUT);
        this.waiting = env.setTimeout(() => {
            this.socket?.close();
            this.finish({ outcome: "unreachable", wasConnected: false });
        }, CONNECT_WITHIN);
        let socket: SocketLike;
        try {
            socket = new env.WebSocket(roomAddress(relay, room.room, "desktop"));
        } catch {
            this.finish({ outcome: "unreachable", wasConnected: false });
            return;
        }
        this.socket = socket;
        socket.binaryType = "arraybuffer";
        socket.onopen = () => {
            this.connected = true;
            env.clearTimeout(this.waiting);
            socket.send(JSON.stringify({ t: "claim", h: room.claim }));
            this.isReady();
        };
        socket.onmessage = ({ data }: { data: unknown }) => {
            if (typeof data === "string") {
                this.onRelayMessage(data);
            } else if (data instanceof ArrayBuffer && data.byteLength <= MAX_HELLO_FRAME) {
                this.receiving = this.receiving.then(() => this.receive(new Uint8Array(data))).catch(() => {});
            }
        };
        socket.onclose = ({ code }: { code?: number }) =>
            this.lost(code === REVOKED_CODE ? { outcome: "revoked" } : { outcome: "unreachable", wasConnected: this.connected });
        socket.onerror = () => {};
    }

    get attemptsLeft() {
        return MAX_ATTEMPTS - this.wrong;
    }

    cancel() {
        this.stop({ outcome: "cancelled" }, "Pairing was cancelled on the other computer.");
    }

    async enter(code: string): Promise<CodeAnswer> {
        if (this.done || this.checking || this.approved) {
            return "ignored";
        }
        if (!/^[0-9]{4}$/.test(code)) {
            return "malformed";
        }
        const { hello } = this;
        if (!hello) {
            return "nobody";
        }
        this.checking = true;
        try {
            const right = await commitment(this.env.crypto, code, hello.pub) === hello.commit;
            if (this.done) {
                return "ignored";
            }
            if (!right) {
                if (++this.wrong >= MAX_ATTEMPTS) {
                    this.stop({ outcome: "too-many-attempts" }, "Too many wrong codes were entered on the other computer.");
                }
                return "wrong";
            }
            await this.approve(hello);
            return "right";
        } catch (error) {
            this.stop({
                outcome: "failed", error: error instanceof SessionError ? error : new SessionError("bad-record", "Pairing failed")
            }, "Pairing failed on the other computer.");
            return "ignored";
        } finally {
            this.checking = false;
        }
    }

    private async approve(hello: Hello) {
        const { crypto } = this.env;
        const mine = await createPairingKeys(crypto);
        const key = await agreeKey(crypto, mine.privateKey, hello.pub);
        if (!key) {
            throw new SessionError("bad-record", "The other device sent a key that cannot be used");
        }
        const plain = utf8(await this.record());
        const box = toBase64Url(await seal(crypto, key, plain));
        plain.fill(0);
        const frame = await this.sealed({ t: "approved", to: hello.pub, pub: mine.pub, box });
        // The last moment at which a second device can stop it
        if (this.done || this.socket?.readyState !== SOCKET_OPEN) {
            return;
        }
        this.approved = hello;
        this.socket.send(frame);
        this.waiting = this.env.setTimeout(() => this.sent(false), ACK_WITHIN);
    }

    private sent(confirmed: boolean) {
        this.finish({ outcome: "approved", device: this.approved!.device, confirmed });
    }

    private onRelayMessage(text: string) {
        const message = readRelayMessage(text);
        if (message?.t === "revoked") {
            this.lost({ outcome: "revoked" });
        } else if (message?.t === "peers") {
            // Nobody else can know the room yet
            this.arrived(message.peers.length);
        } else if (message?.t === "join") {
            this.arrived(1);
        }
    }

    /**
     * A second connection ends pairing without waiting for its hello: it
     * needs the link, too, and may only be listening.
     */
    private arrived(count: number) {
        this.joiners += count;
        if (this.joiners > 1) {
            this.secondDevice();
        }
    }

    private secondDevice() {
        if (!this.approved) {
            this.stop({ outcome: "second-device" }, "More than one device used this link, so pairing was stopped.");
        }
    }

    private async receive(frame: Uint8Array) {
        const plain = await unseal(this.env.crypto, this.room.key, frame);
        const text = plain && fromUtf8(plain);
        if (text === null || this.done) {
            return;
        }
        const message = JSON.parse(text) as { t?: unknown; pub?: unknown; commit?: unknown; device?: unknown } | null;
        if (message?.t === "ack" && this.approved && message.pub === this.approved.pub) {
            this.sent(true);
        } else if (message?.t === "hello" && isPublicKeyText(message.pub) && typeof message.commit === "string") {
            if (!this.hello) {
                this.hello = { pub: message.pub, commit: message.commit, device: label(message.device, 60) || "Unknown device" };
                this.options.onDevice?.(this.hello.device);
            } else if (this.hello.pub !== message.pub) {
                this.secondDevice();
            }
        }
    }

    private async sealed(message: object) {
        return seal(this.env.crypto, this.room.key, utf8(JSON.stringify(message)));
    }

    /** The connection is gone, and with it the invitation: after the approval only the confirmation is missing */
    private lost(outcome: InvitationOutcome) {
        if (this.approved && !this.done) {
            this.sent(false);
        } else {
            this.finish(outcome);
        }
    }

    /** Tells the device why, and closes the room */
    private stop(outcome: InvitationOutcome, reason: string) {
        if (!this.done && !this.approved) {
            this.sending = this.sealed({ t: "rejected", reason }).then((frame) => {
                if (this.socket?.readyState === SOCKET_OPEN) {
                    this.socket.send(frame);
                }
            }).catch(() => {});
            this.finish(outcome);
        }
    }

    private finish(outcome: InvitationOutcome) {
        if (this.done) {
            return;
        }
        this.done = true;
        this.hello = null;
        const { env, socket } = this;
        env.clearTimeout(this.timer);
        env.clearTimeout(this.waiting);
        this.isReady();
        void this.sending.then(() => {
            if (socket?.readyState === SOCKET_OPEN) {
                socket.send(JSON.stringify({ t: "revoke", secret: this.room.owner }));
                env.setTimeout(() => socket.close(), CLOSE_DELAY);
            } else if (this.connected && outcome.outcome !== "revoked") {
                // The link would only be dead because nobody answers. Tried once
                void revokeRoom(env, this.relay, this.room.room, this.room.owner);
            }
        });
        this.resolve(outcome);
    }
}
