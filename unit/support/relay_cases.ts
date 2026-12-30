/**
 * What every relay must do, by section 3 of the session protocol: one list, run
 * against the stand-in (unit/relay_room.test.ts) and against the real Worker
 * (unit/relay_worker.test.ts), so that the two cannot drift apart. A case may
 * use only what a client can see, and nothing that the protocol leaves open:
 * no order in `peers`, none between two senders, no time, and not the close
 * code that a client gets for its own close().
 */
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

/** One connection, and everything that arrived on it, see `logged`. The close code comes last. */
export interface RelayClient {
    readonly log: unknown[];
    send(data: string | Uint8Array<ArrayBuffer>): void;
    close(): void;
}

export interface RelayWorld {
    /** Resolves when the connection has opened, or has failed: then the log is [1006] */
    connect(pathAndQuery: string): Promise<RelayClient>;
    /**
     * Resolves when whatever the relay had to do for these connections is done
     * and has arrived. Nothing may be left over in their logs from this.
     */
    settle(clients: readonly RelayClient[]): Promise<void>;
}

export const newRoom = () => randomBytes(16).toString("base64url");
export const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** How a message is written into the log: long frames as their length only, and `peers` sorted */
export function logged(data: string | ArrayBuffer): unknown {
    if (typeof data !== "string") {
        return data.byteLength > 100 ? { bytes: data.byteLength } : [...new Uint8Array(data)];
    }
    if (data === "pong") {
        return data;
    }
    const message = JSON.parse(data);
    return message.t === "peers" ? { ...message, peers: message.peers.toSorted() } : message;
}

export const peers = (...roles: string[]) => ({ t: "peers", peers: roles });
export const JOIN = { t: "join", role: "phone" };
export const LEAVE = { t: "leave", role: "phone" };
export const REVOKED = [{ t: "revoked" }, 4001];

/** The close of others after a revocation takes ten seconds in the local Workers runtime */
const PATIENCE = 20_000;

/**
 * Checks what arrived since the last call: exactly this and nothing more. It
 * waits for as many entries as are expected, then for the relay to settle.
 */
export async function expectNews(world: RelayWorld, ...expected: [RelayClient, unknown[]][]) {
    const end = Date.now() + PATIENCE;
    while (expected.some(([client, entries]) => client.log.length < entries.length) && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await world.settle(expected.map(([client]) => client));
    expect(expected.map(([client]) => client.log.splice(0))).toEqual(expected.map(([, entries]) => entries));
}

export const tell = (client: RelayClient, message: unknown) => client.send(JSON.stringify(message));

/** Joins one after the other and empties the logs. "desktop" and "phone" are the roles */
export async function gather(world: RelayWorld, room: string, ...roles: string[]): Promise<RelayClient[]> {
    const clients: RelayClient[] = [];
    for (const role of roles) {
        const client = await world.connect(`/ws/${room}?role=${role}`);
        await expectNews(world, [client, [peers(...roles.slice(0, clients.length).sort())]],
            ...clients.map((other): [RelayClient, unknown[]] => [other, [{ t: "join", role }]]));
        clients.push(client);
    }
    return clients;
}

export function relayCases(name: string, world: RelayWorld) {
    const options = { timeout: 60_000 };

    describe.concurrent(`${name}: what every relay does`, () => {
        it("tells the newcomer who is there, and the others that it came", options, async () => {
            const room = newRoom();
            const d = await world.connect(`/ws/${room}?role=desktop`);
            await expectNews(world, [d, [peers()]]);
            const p = await world.connect(`/ws/${room}?role=phone`);
            await expectNews(world, [d, [JOIN]], [p, [peers("desktop")]]);
            const q = await world.connect(`/ws/${room}?role=desktop`);
            const join = { t: "join", role: "desktop" };
            await expectNews(world, [d, [join]], [p, [join]], [q, [peers("desktop", "phone")]]);
        });

        it("takes every role but desktop for phone, and the first of two", options, async () => {
            const room = newRoom();
            const [d] = await gather(world, room, "desktop");
            for (const query of ["", "?role=Desktop", "?role=", "?role=phone&role=desktop"]) {
                await world.connect(`/ws/${room}${query}`);
                await expectNews(world, [d!, [JOIN]]);
            }
            await world.connect(`/ws/${room}?role=desktop&role=phone`);
            await expectNews(world, [d!, [{ t: "join", role: "desktop" }]]);
            const last = await world.connect(`/ws/${room}`);
            await expectNews(world, [last, [peers("desktop", "desktop", "phone", "phone", "phone", "phone")]]);
        });

        it("refuses other addresses", options, async () => {
            const id = "QEFCQ0RFRkdISUpLTE1OTw";
            for (const path of [`/ws/${id}/`, `/ws/${id}A`, `/ws/${id.slice(1)}`, `/ws/${id.slice(1)}.`, `/x/ws/${id}`, "/ws/", "/"]) {
                const client = await world.connect(`${path}?role=phone`);
                expect(client.log, path).toEqual([1006]);
            }
        });

        it("keeps rooms apart", options, async () => {
            const [a, b] = await gather(world, newRoom(), "phone", "phone");
            const [c, d] = await gather(world, newRoom(), "phone", "phone");
            a!.send(Uint8Array.of(1));
            await expectNews(world, [a!, []], [b!, [[1]]]);
            await expectNews(world, [c!, []], [d!, []]);
        });

        it("passes frames to everybody else, unchanged, in the order of their sender, even empty ones", options, async () => {
            const [d, p, q] = await gather(world, newRoom(), "desktop", "phone", "phone");
            const all = Uint8Array.from({ length: 100 }, (_, index) => 255 - index);
            p!.send(Uint8Array.of(1, 2, 3));
            p!.send(new Uint8Array(0));
            p!.send(all);
            await expectNews(world, [d!, [[1, 2, 3], [], [...all]]], [p!, []], [q!, [[1, 2, 3], [], [...all]]]);
            d!.send(Uint8Array.of(4));
            await expectNews(world, [d!, []], [p!, [[4]]], [q!, [[4]]]);
        });

        it("answers exactly ping, to the sender only, and ignores all other text", options, async () => {
            const [d, p] = await gather(world, newRoom(), "desktop", "phone");
            for (const text of ["", " ping", "PING", "hello", "null", "[]", "{}", "1", '{"t":"join","role":"desktop"}', '{"t":"claim"}', '{"t":"revoke"}', '{"t":"revoke","secret":1}']) {
                p!.send(text);
            }
            await expectNews(world, [d!, []], [p!, []]);
            p!.send("ping");
            await expectNews(world, [d!, []], [p!, ["pong"]]);
        });

        it("ignores text of more than 512 units, whatever it says", options, async () => {
            const [d, p] = await gather(world, newRoom(), "desktop", "phone");
            const revoke = (units: number) => {
                const text = JSON.stringify({ t: "revoke", secret: "" });
                // Two bytes each in UTF-8: the units count, not the bytes
                return text.replace('""', `"${"é".repeat(units - text.length)}"`);
            };
            expect([revoke(512).length, revoke(513).length]).toEqual([512, 513]);
            p!.send(revoke(513));
            await expectNews(world, [d!, []], [p!, []]);
            p!.send(revoke(512));
            await expectNews(world, [d!, REVOKED], [p!, REVOKED]);
        });

        it("passes 16 MiB, and closes the sender of one byte more, and nobody else", options, async () => {
            const [d, p] = await gather(world, newRoom(), "desktop", "phone");
            p!.send(new Uint8Array(16_777_216));
            await expectNews(world, [d!, [{ bytes: 16_777_216 }]], [p!, []]);
            p!.send(new Uint8Array(16_777_217));
            // Under way before the close arrives there
            p!.send(Uint8Array.of(1));
            tell(p!, { t: "revoke", secret: "" });
            await expectNews(world, [d!, [LEAVE]], [p!, [1009]]);
        });

        it("keeps no frame for those who come later", options, async () => {
            const room = newRoom();
            const [p] = await gather(world, room, "phone");
            p!.send(Uint8Array.of(1));
            await expectNews(world, [p!, []]);
            const q = await world.connect(`/ws/${room}`);
            await expectNews(world, [q, [peers("phone")]], [p!, [JOIN]]);
        });

        it("tells the others who left, after what it had sent", options, async () => {
            const room = newRoom();
            const [d, p, q] = await gather(world, room, "desktop", "phone", "phone");
            p!.send(Uint8Array.of(7));
            p!.close();
            p!.send(Uint8Array.of(8));
            await expectNews(world, [d!, [[7], LEAVE]], [q!, [[7], LEAVE]]);
            const r = await world.connect(`/ws/${room}`);
            await expectNews(world, [r, [peers("desktop", "phone")]]);
            // Its own close code is not one that means more
            expect(p!.log).toEqual([expect.any(Number)]);
            expect([1009, 4001]).not.toContain(p!.log[0]);
        });

        it("keeps the first well-formed claim of a desktop", options, async () => {
            const [d, p] = await gather(world, newRoom(), "desktop", "phone");
            tell(p!, { t: "claim", h: hash("phone") });
            await expectNews(world, [d!, []], [p!, []]);
            for (const h of [hash("capitals").toUpperCase(), hash("long") + "0", hash("short").slice(1), 1, [hash("list")]]) {
                tell(d!, { t: "claim", h });
            }
            tell(d!, { t: "claim", h: hash("first") });
            tell(d!, { t: "claim", h: hash("later") });
            await expectNews(world, [d!, []], [p!, []]);
            for (const secret of ["phone", "capitals", "list", "later", hash("first"), ""]) {
                tell(d!, { t: "revoke", secret });
                await expectNews(world, [d!, []], [p!, []]);
            }
            tell(d!, { t: "revoke", secret: "first" });
            await expectNews(world, [d!, REVOKED], [p!, REVOKED]);
        });

        it("closes the room for good, for the right secret from either role", options, async () => {
            const room = newRoom();
            const [d, p] = await gather(world, room, "desktop", "phone");
            tell(d!, { t: "claim", h: hash("secret") });
            await expectNews(world, [d!, []], [p!, []]);
            tell(p!, { t: "revoke", secret: "secret" });
            await expectNews(world, [p!, REVOKED], [d!, REVOKED]);
            for (const role of ["desktop", "phone", "phone"]) {
                const late = await world.connect(`/ws/${room}?role=${role}`);
                await expectNews(world, [late, REVOKED]);
            }
        });

        it("needs no secret in a room that nobody claimed", options, async () => {
            const room = newRoom();
            const [p] = await gather(world, room, "phone");
            tell(p!, { t: "revoke", secret: "" });
            await expectNews(world, [p!, REVOKED]);
            await expectNews(world, [await world.connect(`/ws/${room}?role=desktop`), REVOKED]);
        });
    });
}
