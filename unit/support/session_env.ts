/** Help for the tests of app/js/session: a clock moved by hand, vectors, waiting */
import { readFileSync } from "node:fs";
import type { CryptoLike, Environment, SocketConstructor } from "../../app/js/session/environment.ts";
import { environment } from "../../app/js/session/environment.ts";
import type { Bytes } from "../../app/js/session/crypto.ts";
import type { RelayStandIn } from "./relay_room.ts";

export const vectors = (name: string) =>
    JSON.parse(readFileSync(new URL(`../fixtures/session-protocol/${name}.json`, import.meta.url), "utf8"));
export const fromHex = (text: string): Bytes => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** Time that passes only when a test says so */
export class Clock {
    time = 1_000_000;
    private timers = new Map<number, { at: number; callback: () => void }>();
    private last = 0;

    setTimeout = (callback: () => void, ms: number) => {
        this.timers.set(++this.last, { at: this.time + ms, callback });
        return this.last;
    };
    clearTimeout = (timer: unknown) => void this.timers.delete(timer as number);
    now = () => this.time;
    get waiting() {
        return this.timers.size;
    }

    /** Runs what is due, in order, letting the rest of the program go on in between */
    async pass(ms: number) {
        const end = this.time + ms;
        for (;;) {
            const next = [...this.timers].filter(([, { at }]) => at <= end).sort(([a, x], [b, y]) => x.at - y.at || a - b)[0];
            if (!next) {
                break;
            }
            this.timers.delete(next[0]);
            this.time = Math.max(this.time, next[1].at);
            next[1].callback();
            await quiet();
        }
        this.time = end;
        await quiet();
    }
}

/** Lets microtasks and Web Crypto's work on other threads finish */
export async function quiet(rounds = 6) {
    for (let i = 0; i < rounds; i++) {
        await new Promise((resolve) => setImmediate(resolve));
        // An operation given to the thread pool after those already there
        await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(1));
    }
}

/** Waits for something that takes an unknown number of turns, without the clock */
export async function until(condition: () => boolean, what = "the condition") {
    for (let i = 0; i < 2000; i++) {
        if (condition()) {
            return;
        }
        await quiet(1);
    }
    throw new Error("Waited in vain for " + what);
}

/**
 * As `until`, for what the holder does from a timer of the test clock (its list, its writing):
 * the clock goes on meanwhile. Passing the clock once and then waiting is not enough, because
 * the message that starts the timer can arrive after that, and then nothing ever happens.
 */
export async function untilClock(clock: Clock, condition: () => boolean, what = "the condition") {
    for (let i = 0; i < 400; i++) {
        if (condition()) {
            return;
        }
        await clock.pass(250);
        await quiet(1);
    }
    throw new Error("Waited in vain for " + what);
}

export function testEnvironment(relay: RelayStandIn, clock = new Clock(), replace: Partial<Environment> = {}): Environment {
    return environment({
        WebSocket: relay.WebSocket as unknown as SocketConstructor,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        now: clock.now,
        ...replace
    });
}

/** Real cryptography, except that the random numbers are the given ones, in turn */
export function fixedCrypto(random: (Uint8Array | Uint32Array)[], pair?: CryptoKeyPair): CryptoLike {
    const { subtle } = globalThis.crypto;
    return {
        subtle: new Proxy(subtle, {
            get: (target, name: keyof SubtleCrypto) =>
                name === "generateKey" && pair ? async () => pair : (target[name] as () => unknown).bind(target)
        }),
        getRandomValues(array) {
            const next = random.shift();
            if (!next || next.length !== array.length) {
                throw new Error("No random numbers of that length left");
            }
            array.set(next);
            return array;
        }
    };
}
