/**
 * What the session library takes from its surroundings.
 *
 * The library runs in a page, in a worker and in Node (for example in the
 * helper of a coding agent), so nothing here may use `window`, `document` or
 * another type that only a page has. All defaults are globals that exist in all
 * three; tests put their own in their place.
 */

/** The part of a WebSocket that is used. */
export interface SocketLike {
    binaryType: string;
    readonly readyState: number;
    send(data: string | Uint8Array<ArrayBuffer>): void;
    close(code?: number): void;
    onopen: ((event: any) => void) | null;
    onmessage: ((event: any) => void) | null;
    onclose: ((event: any) => void) | null;
    onerror: ((event: any) => void) | null;
}

export type SocketConstructor = new (address: string) => SocketLike;

/** `WebSocket.OPEN` */
export const SOCKET_OPEN = 1;

export type Timer = unknown;

/** The part of `crypto` that is used. */
export interface CryptoLike {
    readonly subtle: SubtleCrypto;
    getRandomValues<T extends Uint8Array<ArrayBuffer> | Uint32Array<ArrayBuffer>>(array: T): T;
}

export interface Environment {
    /** The only source of randomness, so it must be a cryptographic one. */
    crypto: CryptoLike;
    WebSocket: SocketConstructor;
    setTimeout(callback: () => void, ms: number): Timer;
    clearTimeout(timer: Timer): void;
    /** Milliseconds; used for intervals and for the dates in records. */
    now(): number;
}

/** The globals, with replacements. */
export function environment(replace: Partial<Environment> = {}): Environment {
    return {
        crypto: globalThis.crypto,
        // Looked up when it is used: a program without it can still read records
        get WebSocket() {
            return globalThis.WebSocket as unknown as SocketConstructor;
        },
        setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
        clearTimeout: (timer) => globalThis.clearTimeout(timer as number),
        now: () => Date.now(),
        ...replace
    };
}
