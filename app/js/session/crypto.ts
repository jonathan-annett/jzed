/**
 * Frames, keys and encodings of the session protocol, version 1
 * (sections 2, 4.1 and 7 of its description).
 *
 * Every key becomes a CryptoKey that cannot be exported as soon as it arrives.
 * Nothing here can write a key out again.
 */
import type { CryptoLike } from "./environment.ts";
import { SessionError } from "./errors.ts";

export type Bytes = Uint8Array<ArrayBuffer>;

const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
/** What a frame adds to its plaintext */
export const FRAME_OVERHEAD = NONCE_LENGTH + TAG_LENGTH;

const CURVE = { name: "ECDH", namedCurve: "P-256" };

/** A room id: 16 bytes. Passed on as it came, since the relay compares the text. */
export function isRoomId(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{22}$/.test(value);
}

/** A session or pairing key as text: 32 bytes. */
export function isKeyText(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** A public key as text: 65 bytes, the first of them 04. */
export function isPublicKeyText(value: unknown): value is string {
    return typeof value === "string" && /^B[A-Za-z0-9_-]{86}$/.test(value);
}

export function toBase64Url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Null if the text is not base64url without padding. */
export function fromBase64Url(text: string): Bytes | null {
    if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
        return null;
    }
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function utf8(text: string): Bytes {
    return new TextEncoder().encode(text) as Bytes;
}

/** Null if the bytes are not UTF-8. */
export function fromUtf8(bytes: Uint8Array): string | null {
    try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
        return null;
    }
}

/** The key of a session or of a pairing room. It cannot be exported. */
export async function importKey(crypto: CryptoLike, text: string): Promise<CryptoKey> {
    const raw = isKeyText(text) ? fromBase64Url(text) : null;
    if (!raw) {
        throw new SessionError("bad-record", "The key does not have the right form");
    }
    try {
        return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    } finally {
        raw.fill(0);
    }
}

/**
 * Seals a message. The nonce is always random: all devices of a session share
 * the key, so a counter of ours could meet that of another device.
 */
export async function seal(crypto: CryptoLike, key: CryptoKey, plain: Bytes): Promise<Bytes> {
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_LENGTH));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plain));
    const frame = new Uint8Array(NONCE_LENGTH + sealed.length);
    frame.set(nonce);
    frame.set(sealed, NONCE_LENGTH);
    return frame;
}

/** Null for everything that does not open, whatever is wrong with it. */
export async function unseal(crypto: CryptoLike, key: CryptoKey, frame: Uint8Array): Promise<Bytes | null> {
    if (frame.length < FRAME_OVERHEAD) {
        return null;
    }
    const copy = new Uint8Array(frame);
    try {
        const iv = copy.subarray(0, NONCE_LENGTH);
        return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, copy.subarray(NONCE_LENGTH)));
    } catch {
        return null;
    }
}

/** Whether both keys are the same, found out without seeing either. */
export async function sameKey(crypto: CryptoLike, one: CryptoKey, other: CryptoKey): Promise<boolean> {
    return !!await unseal(crypto, other, await seal(crypto, one, new Uint8Array(1)));
}

export interface PairingKeys {
    privateKey: CryptoKey;
    /** The public key as it is sent */
    pub: string;
}

/** The key pair of one pairing attempt. The private key cannot be exported. */
export async function createPairingKeys(crypto: CryptoLike): Promise<PairingKeys> {
    const pair = await crypto.subtle.generateKey(CURVE, false, ["deriveKey"]) as CryptoKeyPair;
    const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
    return { privateKey: pair.privateKey, pub: toBase64Url(new Uint8Array(raw)) };
}

/** Four digits, chosen by the joiner. */
export function createCode(crypto: CryptoLike): string {
    const [random] = crypto.getRandomValues(new Uint32Array(1));
    return String(random! % 10_000).padStart(4, "0");
}

/** Binds the code to the joiner's public key. */
export async function commitment(crypto: CryptoLike, code: string, pub: string): Promise<string> {
    return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(`aceedit-pair:${code}:${pub}`))));
}

/**
 * The key of the sealed record: the shared secret itself, as version 1 has it.
 * Null if the other public key is not a point of the curve.
 */
export async function agreeKey(crypto: CryptoLike, privateKey: CryptoKey, otherPub: unknown): Promise<CryptoKey | null> {
    const raw = isPublicKeyText(otherPub) ? fromBase64Url(otherPub) : null;
    if (!raw) {
        return null;
    }
    try {
        const other = await crypto.subtle.importKey("raw", raw, CURVE, false, []);
        return await crypto.subtle.deriveKey({ name: "ECDH", public: other }, privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    } catch {
        return null;
    }
}

/** Random bytes as text: 16 for a room, 32 for a key or an owner secret. */
export function randomText(crypto: CryptoLike, bytes: number): string {
    return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** What a room is claimed with: the hash of the secret's characters, in hex. */
export async function claimOf(crypto: CryptoLike, owner: string): Promise<string> {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(owner)));
    return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The name of a text in a receipt. */
export async function textHash(crypto: CryptoLike, text: string): Promise<string> {
    return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text))));
}
