import { describe, expect, it } from "vitest";
import * as c from "../app/js/session/crypto.ts";
import { fixedCrypto, fromHex, hex, vectors } from "./support/session_env.ts";

const { crypto } = globalThis;
const frames = vectors("frames");

describe("frames", () => {
    it("are sealed and opened as in aceedit's vectors", async () => {
        const key = await c.importKey(crypto, frames.key);
        for (const { name, nonce, plaintext, frame } of frames.frames) {
            expect(hex(await c.seal(fixedCrypto([fromHex(nonce)]), key, fromHex(plaintext))), name).toBe(frame);
            expect(hex((await c.unseal(crypto, key, fromHex(frame)))!), name).toBe(plaintext);
        }
    });

    it("are refused in one and the same way, whatever is wrong", async () => {
        const key = await c.importKey(crypto, frames.key);
        for (const { name, frame } of frames.rejected) {
            expect(await c.unseal(crypto, key, fromHex(frame)), name).toBeNull();
        }
        for (const length of [0, 1, 12, 27, 28, 1000]) {
            expect(await c.unseal(crypto, key, new Uint8Array(length)), String(length)).toBeNull();
        }
        const other = await c.importKey(crypto, "A".repeat(43));
        expect(await c.unseal(crypto, other, fromHex(frames.frames[0].frame))).toBeNull();
    });

    it("have a fresh random nonce each", async () => {
        const key = await c.importKey(crypto, frames.key);
        const nonces = await Promise.all(Array.from({ length: 200 }, async () => hex((await c.seal(crypto, key, new Uint8Array(1))).subarray(0, 12))));
        expect(new Set(nonces).size).toBe(200);
    });
});

describe("keys", () => {
    it("cannot be exported, neither a session's nor those of a pairing", async () => {
        const session = await c.importKey(crypto, frames.key);
        const mine = await c.createPairingKeys(crypto);
        const other = await c.createPairingKeys(crypto);
        const agreed = (await c.agreeKey(crypto, mine.privateKey, other.pub))!;
        for (const [key, format] of [[session, "raw"], [session, "jwk"], [agreed, "raw"], [agreed, "jwk"], [mine.privateKey, "pkcs8"], [mine.privateKey, "jwk"]] as const) {
            expect(key.extractable).toBe(false);
            await expect(crypto.subtle.exportKey(format as "jwk", key)).rejects.toThrow();
        }
        expect(JSON.stringify(session)).not.toContain(frames.key.slice(0, 10));
    });

    it("are compared without being seen", async () => {
        const key = await c.importKey(crypto, frames.key);
        expect(await c.sameKey(crypto, key, await c.importKey(crypto, frames.key))).toBe(true);
        expect(await c.sameKey(crypto, key, await c.importKey(crypto, "A".repeat(43)))).toBe(false);
    });

    it.each(["", "short", "A".repeat(42), "A".repeat(44), "A".repeat(42) + "=", "A".repeat(42) + "+", "A".repeat(42) + "\n"])("are refused when malformed: %j", async (text) => {
        expect(c.isKeyText(text)).toBe(false);
        await expect(c.importKey(crypto, text)).rejects.toMatchObject({ code: "bad-record" });
    });

    it("are not agreed on with something that is not a point of the curve", async () => {
        const { privateKey, pub } = await c.createPairingKeys(crypto);
        expect(c.isPublicKeyText(pub)).toBe(true);
        for (const other of [undefined, 5, "", pub.slice(1), pub + "A", "B" + "A".repeat(86), "A" + pub.slice(1)]) {
            expect(await c.agreeKey(crypto, privateKey, other), String(other)).toBeNull();
        }
    });
});

it("reads base64url strictly", () => {
    expect(c.toBase64Url(c.fromBase64Url(frames.key)!)).toBe(frames.key);
    for (const text of ["=", "A", "AA==", "A+", "A/", "A A", "é"]) {
        expect(c.fromBase64Url(text), text).toBeNull();
    }
});
