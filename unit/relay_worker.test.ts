/**
 * The real relay (relay/), run by `wrangler dev --local` on this computer: the
 * same list as for the stand-in, and what the relay has beyond the protocol.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_CONNECTIONS } from "../relay/rules.ts";
import { expectNews, gather, JOIN, LEAVE, newRoom, peers, relayCases, type RelayClient } from "./support/relay_cases.ts";
import { RelayWorker } from "./support/relay_worker.ts";

// Not 8787, and none that a browser test uses. Not 4190: programs that follow
// the web's rules, and Node's WebSocket, refuse to connect to it
const PORT = 4186;
const STRICT_PORT = 4187;
const LOCAL = "http://localhost:4173";
const EDITOR = "https://jzed.dev";

let relay: RelayWorker;
/** As shipped, but for a higher minimum version */
let strict: RelayWorker;

beforeAll(async () => {
    // Not at the same time: two that start together can pick the same inner port
    relay = await RelayWorker.start(PORT, LOCAL, { TEST_ORIGIN: LOCAL });
    strict = await RelayWorker.start(STRICT_PORT, EDITOR, { TEST_MIN_VERSION: "3" });
}, 130_000);

afterAll(() => {
    relay?.stop();
    strict?.stop();
});

relayCases("Worker", {
    connect: (pathAndQuery) => relay.connect(pathAndQuery),
    settle: (clients) => relay.settle(clients)
});

describe.concurrent("the answers before a connection", { timeout: 30_000 }, () => {
    const address = () => `/ws/${newRoom()}?role=phone`;

    it("are 404 for another address and 426 without a WebSocket, whatever the origin", async () => {
        for (const headers of [{}, { Origin: LOCAL }, { Origin: "https://evil.example" }] as Record<string, string>[]) {
            for (const upgrade of [true, false]) {
                for (const path of ["/", "/ws/", `/ws/${newRoom()}/`, `/ws/${newRoom()}A`, "/pair/x"]) {
                    expect((await relay.knock(path, headers, upgrade)).status, path).toBe(404);
                }
            }
            expect((await relay.knock(address(), headers, false)).status).toBe(426);
        }
    });

    it("are 101 for the editor and 403 for every other origin", async () => {
        for (const Origin of [EDITOR, LOCAL]) {
            expect((await relay.knock(address(), { Origin })).status, Origin).toBe(101);
        }
        expect((await relay.knock(address())).status, "no origin").toBe(403);
        for (const Origin of ["https://evil.example", "https://jzed.dev:8443", "http://jzed.dev", "https://jzed.dev.evil.example", "http://localhost:4174", "http://localhost", "null"]) {
            expect((await relay.knock(address(), { Origin })).status, Origin).toBe(403);
        }
    });

    it("know no local origin without the test's variable", async () => {
        expect((await strict.knock(address() + "&v=3", { Origin: EDITOR })).status).toBe(101);
        expect((await strict.knock(address() + "&v=3", { Origin: LOCAL })).status).toBe(403);
    });

    it("leave the room alone when they refuse", async () => {
        const room = newRoom();
        const [p] = await gather(relay, room, "phone");
        expect((await relay.knock(`/ws/${room}`, { Origin: "https://evil.example" })).status).toBe(403);
        await expectNews(relay, [p!, []]);
    });

    it("set no cookie", async () => {
        const answers = [await relay.knock(address(), { Origin: EDITOR }), await relay.knock(address()), await relay.knock("/"), await relay.knock(address(), {}, false)];
        expect(answers.map(({ status }) => status)).toEqual([101, 403, 404, 426]);
        for (const { headers } of answers) {
            expect(headers).not.toHaveProperty("set-cookie");
        }
    });
});

describe.concurrent("a full room", { timeout: 60_000 }, () => {
    it("has 16 connections, refuses the 17th with 429, and has a place again when one leaves", async () => {
        expect(MAX_CONNECTIONS).toBe(16);
        const room = newRoom();
        const clients = await gather(relay, room, "desktop", ...Array<string>(15).fill("phone"));
        expect((await relay.knock(`/ws/${room}`, { Origin: LOCAL })).status).toBe(429);
        expect((await relay.connect(`/ws/${room}`)).log).toEqual([1006]);
        // Nobody inside notices
        await expectNews(relay, ...clients.map((client): [RelayClient, unknown[]] => [client, []]));
        // Other rooms have places of their own
        await gather(relay, newRoom(), "phone");
        clients.pop()!.close();
        await expectNews(relay, ...clients.map((client): [RelayClient, unknown[]] => [client, [LEAVE]]));
        const next = await relay.connect(`/ws/${room}`);
        await expectNews(relay, [next, [peers("desktop", ...Array<string>(14).fill("phone"))]],
            ...clients.map((client): [RelayClient, unknown[]] => [client, [JOIN]]));
    });

    it("has no more than 16 when 24 come at once", async () => {
        const room = newRoom();
        const clients = await Promise.all(Array.from({ length: 24 }, () => relay.connect(`/ws/${room}`)));
        expect(clients.filter((client) => client.log.at(-1) === 1006).length).toBe(8);
    });
});

describe.concurrent("a client's version", { timeout: 30_000 }, () => {
    const refusal = (min: number) => [{ t: "refused", reason: "version", min }, 4010];

    it("may be missing, 1 or higher for now, and 0 is refused", async () => {
        for (const query of ["", "?v=1", "?v=2", "?v=x"]) {
            await expectNews(relay, [await relay.connect(`/ws/${newRoom()}${query}`), [peers()]]);
        }
        await expectNews(relay, [await relay.connect(`/ws/${newRoom()}?v=0`), refusal(1)]);
    });

    it("is refused below a higher minimum, with the reason, and nobody in the room hears of it", async () => {
        const room = newRoom();
        const first = await strict.connect(`/ws/${room}?role=desktop&v=3`);
        await expectNews(strict, [first, [peers()]]);
        for (const query of ["?v=2", "?role=desktop&v=2", "?v=1", "", "?v=2&v=3"]) {
            await expectNews(strict, [await strict.connect(`/ws/${room}${query}`), refusal(3)], [first, []]);
        }
        await expectNews(strict, [await strict.connect(`/ws/${room}?v=4`), [peers("desktop")]], [first, [JOIN]]);
    });
});
