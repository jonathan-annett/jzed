/**
 * Reads the vectors of the session protocol, which are aceedit's own
 * output, using only Web Crypto and the rules of the protocol.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const load = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/session-protocol/${name}.json`, import.meta.url), "utf8"));
const frames = load("frames");
const pairing = load("pairing");
const messages = load("messages");
const links = load("links");

type Bytes = Uint8Array<ArrayBuffer>;
const { subtle } = globalThis.crypto;
const fromHex = (text: string): Bytes => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const hex = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as Uint8Array).toString("hex");
const utf8 = (text: string): Bytes => new TextEncoder().encode(text);
const text = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const fromBase64Url = (value: string): Bytes => Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
const base64Url = (bytes: ArrayBuffer | Uint8Array) =>
    btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const sha256 = async (value: string) => subtle.digest("SHA-256", utf8(value));

/** 4.1: nonce, ciphertext, tag; nothing authenticated besides */
const aesKey = (raw: Bytes) => subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
async function seal(key: CryptoKey, nonce: Bytes, plain: Bytes): Promise<Bytes> {
    const cipher = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plain));
    return Uint8Array.of(...nonce, ...cipher);
}
async function open(key: CryptoKey, frame: Bytes): Promise<Bytes> {
    return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: frame.slice(0, 12) }, key, frame.slice(12)));
}

/** 7.4: the shared secret of P-256 is the key */
async function agree(privateJwk: JsonWebKey, otherPub: string): Promise<CryptoKey> {
    const curve = { name: "ECDH", namedCurve: "P-256" };
    const mine = await subtle.importKey("jwk", { kty: privateJwk.kty, crv: privateJwk.crv, x: privateJwk.x, y: privateJwk.y, d: privateJwk.d }, curve, false, ["deriveBits"]);
    const other = await subtle.importKey("raw", fromBase64Url(otherPub), curve, false, []);
    return aesKey(new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: other }, mine, 256)));
}

/** 4.2: lib0's variable-length numbers, strings and byte arrays */
class Reader {
    private at = 0;
    constructor(private readonly bytes: Uint8Array) {}
    get rest() {
        return this.bytes.length - this.at;
    }
    number(): number {
        let value = 0;
        for (let factor = 1; ; factor *= 128) {
            const byte = this.bytes[this.at++]!;
            value += (byte & 127) * factor;
            if (byte < 128) {
                return value;
            }
        }
    }
    array(): Uint8Array {
        const length = this.number();
        expect(this.rest).toBeGreaterThanOrEqual(length);
        return this.bytes.subarray(this.at, this.at += length);
    }
    string(): string {
        return text(this.array());
    }
}

describe("every file", () => {
    it.each(Object.entries({ frames, pairing, messages, links }))("%s says what it is and where it comes from", (_name, file) => {
        expect(file.about).toMatch(/\w/);
        expect(file.generatedFrom).toEqual({ repository: "aceedit", commit: frames.generatedFrom.commit });
        expect(file.generatedFrom.commit).toMatch(/^[0-9a-f]{40}$/);
    });
});

describe("frames", () => {
    it("have ids and keys in base64url without padding", () => {
        expect(base64Url(fromHex(frames.sessionIdBytes))).toBe(frames.sessionId);
        expect(base64Url(fromHex(frames.keyBytes))).toBe(frames.key);
        expect(hex(fromBase64Url(frames.key))).toBe(frames.keyBytes);
        expect([frames.sessionId.length, frames.key.length]).toEqual([22, 43]);
    });

    it("are the nonce, the ciphertext and the tag, both ways", async () => {
        const key = await aesKey(fromBase64Url(frames.key));
        expect(frames.frames.length).toBeGreaterThan(3);
        for (const vector of frames.frames) {
            expect(hex(await seal(key, fromHex(vector.nonce), fromHex(vector.plaintext))), vector.name).toBe(vector.frame);
            expect(hex(await open(key, fromHex(vector.frame))), vector.name).toBe(vector.plaintext);
            expect(vector.frame.length / 2).toBe(vector.plaintext.length / 2 + 28);
        }
        expect(new Set(frames.frames.map((vector: { nonce: string }) => vector.nonce)).size).toBe(frames.frames.length);
    });

    it("are refused when changed or cut", async () => {
        const key = await aesKey(fromBase64Url(frames.key));
        for (const vector of frames.rejected) {
            await expect(open(key, fromHex(vector.frame)), vector.name).rejects.toThrow();
        }
    });
});

describe("pairing", () => {
    it("has codes of four digits and commitments bound to the joiner's key", async () => {
        for (const { random, code, commit } of pairing.codes) {
            expect(code).toBe(String(random % 10_000).padStart(4, "0"));
            expect(base64Url(await sha256(`aceedit-pair:${code}:${pairing.joiner.pub}`))).toBe(commit);
        }
    });

    it("has public keys as uncompressed points", () => {
        for (const side of [pairing.joiner, pairing.holder]) {
            const point = Uint8Array.of(4, ...fromBase64Url(side.privateJwk.x), ...fromBase64Url(side.privateJwk.y));
            expect(base64Url(point)).toBe(side.pub);
            expect(side.pub).toHaveLength(87);
        }
    });

    it("seals the session record so that both sides, and only they, can open it", async () => {
        const holder = await agree(pairing.holder.privateJwk, pairing.joiner.pub);
        const joiner = await agree(pairing.joiner.privateJwk, pairing.holder.pub);
        expect(pairing.sealed.map((vector: { payload: { ephemeral: boolean } }) => vector.payload.ephemeral)).toEqual([false, true]);
        for (const { name, payload, plaintext, nonce, box } of pairing.sealed) {
            expect(JSON.parse(plaintext), name).toEqual(payload);
            expect(Object.keys(payload.record).sort()).toEqual(["device", "id", "key", "name"]);
            expect(base64Url(await seal(holder, fromHex(nonce), utf8(plaintext)))).toBe(box);
            expect(text(await open(joiner, fromBase64Url(box)))).toBe(plaintext);
            await expect(open(await aesKey(fromBase64Url(pairing.channel.key)), fromBase64Url(box))).rejects.toThrow();
        }
    });

    it("sends its messages as JSON under the pairing key", async () => {
        const { channel } = pairing;
        const key = await aesKey(fromBase64Url(channel.key));
        for (const { message, plaintext, frame } of channel.messages) {
            expect(text(await open(key, fromHex(frame)))).toBe(plaintext);
            expect(JSON.parse(plaintext)).toEqual(message);
        }
        const [hello, approved, rejected, ack] = channel.messages.map((entry: { message: object }) => entry.message);
        expect(hello).toMatchObject({ t: "hello", pub: pairing.joiner.pub, device: expect.any(String) });
        expect(pairing.codes.map((entry: { commit: string }) => entry.commit)).toContain(hello.commit);
        expect(approved).toEqual({ t: "approved", to: hello.pub, pub: pairing.holder.pub, box: pairing.sealed[0].box });
        expect(rejected).toEqual({ t: "rejected", reason: expect.any(String) });
        expect(ack).toEqual({ t: "ack", pub: hello.pub });
    });

    it("claims the room, and gives it up with the same secret", async () => {
        const { room, owner, urls, holderText } = pairing.channel;
        expect(urls).toEqual(["desktop", "phone"].map((role) => `wss://relay.example/ws/${room}?role=${role}`));
        expect(holderText.map((entry: string) => JSON.parse(entry))).toEqual([{ t: "claim", h: hex(await sha256(owner)) }, { t: "revoke", secret: owner }]);
    });
});

describe("session messages", () => {
    interface Message { step: string; from: "holder" | "joiner"; plaintext: string; frame: string }
    const all: Message[] = messages.messages;

    function read({ plaintext }: Message): [string, ...unknown[]] {
        const reader = new Reader(fromHex(plaintext));
        const kind = reader.number();
        let result: [string, ...unknown[]];
        if (kind === 0) {
            const type = ["step 1", "step 2", "update"][reader.number()]!;
            result = [type, reader.array()];
        } else if (kind === 1) {
            result = ["presence", reader.string(), reader.string()];
        } else {
            expect(kind).toBe(2);
            result = ["signal", reader.string(), reader.string(), JSON.parse(reader.string())];
        }
        expect(reader.rest).toBe(0);
        return result;
    }

    it("open with the session key", async () => {
        const key = await aesKey(fromBase64Url(messages.key));
        for (const message of all) {
            expect(hex(await open(key, fromHex(message.frame)))).toBe(message.plaintext);
        }
        expect(new Set(all.map(({ frame }) => frame.slice(0, 24))).size).toBe(all.length);
    });

    it("begin with step 1 and presence on both sides, and answer step 1 with step 2", () => {
        const names = (step: string, from: string) => all.filter((message) => message.step === step && message.from === from).map((message) => read(message)[0]);
        expect(names("holder connects, alone", "holder")).toEqual(["step 1", "presence"]);
        expect(names("joiner connects", "holder").filter((name) => name !== "signal")).toEqual(["step 1", "presence", "step 2"]);
        expect(names("joiner connects", "joiner").filter((name) => name !== "signal")).toEqual(["step 1", "presence", "step 2"]);
        expect([names("joiner types", "joiner"), names("holder deletes", "holder"), names("joiner creates a file", "joiner")]).toEqual([["update"], ["update"], ["update"]]);
        expect([names("joiner types", "holder"), names("holder deletes", "joiner")]).toEqual([[], []]);
    });

    it("name role and client in presence, and one client in signals", () => {
        const { holder, joiner } = messages.clientIds;
        const own = { holder, joiner };
        const other = { holder: joiner, joiner: holder };
        const types: string[] = [];
        for (const message of all) {
            const [name, first, second, signal] = read(message);
            if (name === "presence") {
                expect([first, second]).toEqual([message.from === "holder" ? "desktop" : "phone", own[message.from]]);
                expect(fromBase64Url(String(second))).toHaveLength(9);
            } else if (name === "signal") {
                expect([first, second]).toEqual([own[message.from], other[message.from]]);
                types.push((signal as { type: string }).type);
            }
        }
        expect(types.sort()).toEqual(["answer", "candidate", "offer"]);
    });

    it("carry Yjs state vectors and updates", () => {
        const step1 = all.filter((message) => read(message)[0] === "step 1");
        const clients = step1.map((message) => {
            const vector = new Reader(read(message)[1] as Uint8Array);
            const ids = Array.from({ length: vector.number() }, () => [vector.number(), vector.number()][0]);
            expect(vector.rest).toBe(0);
            return [message.from, ids];
        });
        expect(clients).toEqual([["holder", [1001]], ["joiner", [2002]], ["holder", [1001]]]);
        const insert = all.find((message) => message.step === "joiner types")!;
        expect(insert.plaintext).toContain(hex(utf8("// é\r\n")));
        const state = messages.finalStateAsUpdate;
        for (const [path, content] of Object.entries(messages.final.files)) {
            expect(state, path).toContain(hex(utf8(path)));
            expect(typeof content).toBe("string");
        }
        expect(messages.final.files["src/main.js"]).toBe("a = 1;\r\n// é\r\nlet b = 2;\r\n");
        expect(messages.final.meta).toEqual({ active: "src/main.js", device: "Mac · Chrome", folder: "my-project", phoneSeen: true });
    });

    it("go with a claim and a revocation in clear", async () => {
        const { sessionId, urls, texts, owner } = messages;
        expect(urls).toEqual(["desktop", "phone"].map((role) => `wss://relay.example/ws/${sessionId}?role=${role}`));
        expect(texts.map((entry: { from: string; text: string }) => [entry.from, JSON.parse(entry.text)])).toEqual([
            ["holder", { t: "claim", h: hex(await sha256(owner)) }],
            ["holder", { t: "revoke", secret: owner }]
        ]);
    });
});

describe("links", () => {
    /** 7.1, as aceedit's page reads them */
    function parse(link: string) {
        const url = new URL(link);
        const room = /^\/pair\/([^/]+)\/?$/.exec(url.pathname)?.[1];
        const key = url.hash.slice(1);
        if (room === undefined) {
            return { result: "not a pairing link" };
        }
        return /^[A-Za-z0-9_-]{22}$/.test(room) && /^[A-Za-z0-9_-]{43}$/.test(key) ? { result: "accepted", room, key } : { result: "refused" };
    }

    it("are read as aceedit reads them", () => {
        for (const { name, link, ...expected } of links.links) {
            expect(parse(link), name).toEqual(expected);
        }
        const results = links.links.map((entry: { result: string }) => entry.result);
        expect(new Set(results)).toEqual(new Set(["accepted", "refused", "not a pairing link"]));
    });
});
