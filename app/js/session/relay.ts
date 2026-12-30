/**
 * What both kinds of room share: the address and the relay's own messages
 * (the session protocol, section 3).
 */
import { SessionError } from "./errors.ts";

/**
 * The role on the wire. Version 1 knows only these two: `desktop` is the holder
 * of the session, `phone` every other device, whatever it is.
 */
export type WireRole = "desktop" | "phone";

export const REVOKED_CODE = 4001;
export const TOO_LARGE_CODE = 1009;
/** Longest binary message */
export const MAX_FRAME = 16 * 1024 * 1024;

export type RelayMessage =
    | { t: "peers"; peers: WireRole[] }
    | { t: "join" | "leave"; role: WireRole }
    | { t: "revoked" };

export function isWireRole(value: unknown): value is WireRole {
    return value === "desktop" || value === "phone";
}

/** Null for everything that is not a message of version 1, `pong` included. */
export function readRelayMessage(text: string): RelayMessage | null {
    let message: { t?: unknown; peers?: unknown; role?: unknown } | null;
    try {
        message = JSON.parse(text);
    } catch {
        return null;
    }
    switch (message?.t) {
        case "revoked":
            return { t: "revoked" };
        case "peers":
            return Array.isArray(message.peers) ? { t: "peers", peers: message.peers.filter(isWireRole) } : null;
        case "join":
        case "leave":
            return isWireRole(message.role) ? { t: message.t, role: message.role } : null;
        default:
            return null;
    }
}

/**
 * The origin of a relay in one spelling, such as `https://relay.example`.
 * Without encryption (`http:`) only on this computer, for development.
 */
export function relayOrigin(address: string): string {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        throw new SessionError("unknown-relay", "Not the address of a relay");
    }
    const local = /^(?:.+\.)?localhost$|^127\.0\.0\.1$|^\[::1\]$/.test(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
        throw new SessionError("unknown-relay", "A relay needs an encrypted connection");
    }
    return url.origin;
}

export function roomAddress(relay: string, room: string, role: WireRole): string {
    return `${relayOrigin(relay).replace(/^http/, "ws")}/ws/${room}?role=${role}`;
}
