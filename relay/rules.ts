/**
 * The relay's numbers and its two checks at the door. Nothing here needs the
 * Workers runtime, so the tests read the same constants.
 * The protocol is section 3 of the session protocol, which is frozen.
 */

/** 128 random bits in base64url, 22 characters. Nothing before, nothing after. */
export const ROOM_PATH = /^\/ws\/([A-Za-z0-9_-]{22})$/;

/** The longest binary message passed on, in bytes. The sender of a longer one is closed. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
/** Longer text messages are ignored (UTF-16 units). */
export const MAX_TEXT_UNITS = 512;
/** Connections in one room. The next one gets HTTP 429 instead of a WebSocket. */
export const MAX_CONNECTIONS = 16;

/** Close code: the room was revoked. Final. */
export const REVOKED_CODE = 4001;
/** Close code: the sender's own message was too large. */
export const TOO_LARGE_CODE = 1009;
/** Close code: the client is older than this relay accepts. Final until the editor is reloaded. */
export const REFUSED_VERSION_CODE = 4010;

/** The oldest client version (`v=` in the address) that is let into a room. */
export const MIN_VERSION = 1;

/** The editors that may use this relay. */
export const EDITOR_ORIGINS: readonly string[] = ["https://jzed.dev"];

/**
 * Two variables for tests, given on the command line of `wrangler dev`. They
 * must never be in wrangler.relay.jsonc (unit/relay_rules.test.ts checks).
 */
export interface TestSettings {
    /** One more allowed origin. Only `http://localhost`, with or without a port, has any effect. */
    readonly TEST_ORIGIN?: string;
    /** A higher minimum version. It cannot lower the real one. */
    readonly TEST_MIN_VERSION?: string;
}

/**
 * Whether a page of this origin may open a WebSocket. This stops other web
 * pages, because a browser always sends the true origin. It does NOT stop
 * other programs: they can send any header they like.
 */
export function originAllowed(origin: string | null, settings: TestSettings): boolean {
    if (origin === null) {
        return false;
    }
    return EDITOR_ORIGINS.includes(origin) ||
        (origin === settings.TEST_ORIGIN && /^http:\/\/localhost(:\d{1,5})?$/.test(origin));
}

/** The client's version: the first `v`. Absent, or not a plain whole number, means 1. */
export function clientVersion(query: URLSearchParams): number {
    const value = query.get("v") ?? "";
    return /^\d+$/.test(value) ? Number(value) : 1;
}

export function minVersion(settings: TestSettings): number {
    return Math.max(MIN_VERSION, Number(settings.TEST_MIN_VERSION) || 0);
}
