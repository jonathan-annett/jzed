/**
 * The holder's side of the protocol for tests, written from the rules of
 * the session protocol. It uses Web Crypto, Yjs and lib0 by itself, so that a
 * mistake of the library is not repeated here.
 */
import { createHash } from "node:crypto";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { quiet } from "./session_env.ts";
import type { RelayStandIn, StandInSocket } from "./relay_room.ts";

export type Bytes = Uint8Array<ArrayBuffer>;
const { subtle } = globalThis.crypto;
const utf8 = (text: string) => new TextEncoder().encode(text) as Bytes;
export const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, "base64url")) as Bytes;
export const randomText = (length: number) => base64Url(globalThis.crypto.getRandomValues(new Uint8Array(length)));

const aes = (key: string) => subtle.importKey("raw", bytesOf(key), "AES-GCM", false, ["encrypt", "decrypt"]);

export async function sealWith(key: CryptoKey, plain: Bytes): Promise<Bytes> {
    const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
    return Buffer.concat([nonce, new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plain))]) as unknown as Bytes;
}

export async function openWith(key: CryptoKey, frame: Bytes): Promise<Bytes> {
    return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: frame.slice(0, 12) }, key, frame.slice(12)));
}

/** A connection that keeps what arrives and opens it with a key */
export class Line {
    readonly texts: string[] = [];
    readonly frames: Bytes[] = [];
    readonly socket: StandInSocket;
    private queue: Promise<unknown> = Promise.resolve();

    constructor(relay: RelayStandIn, room: string, role: string, private readonly key: string, onPlain?: (plain: Bytes) => void | Promise<void>, onText?: (text: string) => void) {
        this.socket = new relay.WebSocket(`wss://relay.example/ws/${room}?role=${role}`);
        this.socket.binaryType = "arraybuffer";
        this.socket.onmessage = ({ data }) => {
            if (typeof data === "string") {
                this.texts.push(data);
                onText?.(data);
                return;
            }
            const frame = new Uint8Array(data as ArrayBuffer);
            this.frames.push(frame);
            this.queue = this.queue.then(async () => onPlain?.(await openWith(await aes(this.key), frame))).catch(() => {});
        };
    }

    text(message: unknown) {
        this.socket.send(JSON.stringify(message));
    }

    async plain(bytes: Bytes) {
        this.socket.send(await sealWith(await aes(this.key), bytes));
    }

    json(message: unknown) {
        return this.plain(utf8(JSON.stringify(message)));
    }
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** The holder of a pairing room. The test says when to approve and with what. */
export class PairingHolder {
    readonly room = randomText(16);
    readonly key = randomText(32);
    readonly owner = randomText(32);
    readonly link = `https://relay.example/pair/${this.room}#${this.key}`;
    readonly messages: Record<string, string>[] = [];
    readonly line: Line;

    constructor(relay: RelayStandIn) {
        this.line = new Line(relay, this.room, "desktop", this.key, (plain) => void this.messages.push(JSON.parse(new TextDecoder().decode(plain))));
        this.line.socket.addEventListener("open", () => this.line.text({ t: "claim", h: hash(this.owner) }));
    }

    get hellos() {
        return this.messages.filter(({ t }) => t === "hello");
    }

    get acks() {
        return this.messages.filter(({ t }) => t === "ack");
    }

    /** Step 5: whether the code belongs to the hello */
    codeFits(code: string, hello = this.hellos[0]!) {
        return createHash("sha256").update(`aceedit-pair:${code}:${hello.pub}`).digest("base64url") === hello.commit;
    }

    async approve(payload: unknown, change: Record<string, unknown> = {}) {
        const hello = this.hellos[0]!;
        const curve = { name: "ECDH", namedCurve: "P-256" };
        const mine = await subtle.generateKey(curve, true, ["deriveBits"]) as CryptoKeyPair;
        const other = await subtle.importKey("raw", bytesOf(hello.pub!), curve, false, []);
        const secret = base64Url(new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: other }, mine.privateKey, 256)));
        const plain = utf8(typeof payload === "string" ? payload : JSON.stringify(payload));
        await this.line.json({
            t: "approved", to: hello.pub, pub: base64Url(new Uint8Array(await subtle.exportKey("raw", mine.publicKey))),
            box: base64Url(await sealWith(await aes(secret), plain)), ...change
        });
        await quiet();
    }

    revoke() {
        this.line.text({ t: "revoke", secret: this.owner });
    }
}

export const goodPayload = (change: Record<string, unknown> = {}, ephemeral: unknown = false) =>
    ({ record: { id: randomText(16), key: randomText(32), name: "my-project", device: "Mac · Chrome", ...change }, ephemeral });

/** The holder of a session: a document kept equal by hand, and all that arrived. */
export class SessionHolder {
    readonly doc = new Y.Doc();
    readonly files = this.doc.getMap<Y.Text>("files");
    readonly meta = this.doc.getMap<unknown>("meta");
    /** What arrived, by name */
    readonly log: string[] = [];
    readonly clientId = randomText(9);
    line!: Line;

    constructor(readonly relay: RelayStandIn, readonly id = randomText(16), readonly key = randomText(32), readonly owner = randomText(32)) {
        this.doc.on("update", (update: Uint8Array, origin: unknown) => {
            if (origin !== this) {
                void this.sync(2, update);
            }
        });
        this.connect();
    }

    connect() {
        this.line = new Line(this.relay, this.id, "desktop", this.key, (plain) => this.receive(plain), (text) => {
            if (JSON.parse(text).t === "join") {
                this.greet();
            }
        });
        this.line.socket.addEventListener("open", () => {
            this.line.text({ t: "claim", h: hash(this.owner) });
            this.greet();
        });
    }

    greet() {
        void this.sync(0, Y.encodeStateVector(this.doc));
        this.presence();
    }

    presence(role = "desktop") {
        return this.send((encoder) => {
            encoding.writeVarUint(encoder, 1);
            encoding.writeVarString(encoder, role);
            encoding.writeVarString(encoder, this.clientId);
        });
    }

    sync(type: number, content: Uint8Array) {
        return this.send((encoder) => {
            encoding.writeVarUint(encoder, 0);
            encoding.writeVarUint(encoder, type);
            encoding.writeVarUint8Array(encoder, content);
        });
    }

    send(write: (encoder: encoding.Encoder) => void) {
        const encoder = encoding.createEncoder();
        write(encoder);
        return this.line.plain(encoding.toUint8Array(encoder) as Bytes);
    }

    private receive(plain: Bytes) {
        const decoder = decoding.createDecoder(plain);
        const kind = decoding.readVarUint(decoder);
        if (kind === 1) {
            this.log.push(`presence ${decoding.readVarString(decoder)}`);
        } else if (kind === 0) {
            const type = decoding.readVarUint(decoder);
            const content = decoding.readVarUint8Array(decoder);
            this.log.push(["step 1", "step 2", "update"][type]!);
            if (type === 0) {
                void this.sync(1, Y.encodeStateAsUpdate(this.doc, content));
            } else {
                Y.applyUpdate(this.doc, content, this);
            }
        }
    }

    put(path: string, text: string) {
        this.files.set(path, new Y.Text(text));
    }

    text(path: string) {
        return this.files.get(path)?.toString();
    }

    revoke() {
        this.line.text({ t: "revoke", secret: this.owner });
    }
}
