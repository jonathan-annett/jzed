/**
 * The stand-in for the session relay keeps the rules of the session protocol,
 * section 3. What a client can see is in support/relay_cases.ts and also runs
 * against the real Worker; the rest here is what only the stand-in has.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { logged, relayCases, type RelayClient } from "./support/relay_cases.ts";
import { MAX_FRAME, RelayStandIn, type StandInOptions, type StandInSocket } from "./support/relay_room.ts";

const ID = "QEFCQ0RFRkdISUpLTE1OTw";
const SECRET = "test secret";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Everything that arrived: control messages as objects, frames as arrays of bytes, the close code as a number */
type Client = StandInSocket & { log: unknown[] };

function setup(options?: StandInOptions) {
    const relay = new RelayStandIn(options);
    const join = async (query = "?role=phone", path = `/ws/${ID}`): Promise<Client> => {
        const log: unknown[] = [];
        const socket = Object.assign(new relay.WebSocket("wss://relay.example" + path + query), { log });
        socket.binaryType = "arraybuffer";
        socket.onmessage = ({ data }) => {
            log.push(typeof data !== "string" ? [...new Uint8Array(data)] : data === "pong" ? data : JSON.parse(data));
        };
        socket.onclose = ({ code }) => log.push(code);
        await settle();
        return socket;
    };
    return { relay, join, desktop: () => join("?role=desktop") };
}

async function tell(socket: StandInSocket, message: unknown) {
    socket.send(typeof message === "string" ? message : JSON.stringify(message));
    await settle();
}

/** What arrived since the last call */
const news = (...clients: Client[]) => clients.map((client) => client.log.splice(0));

const JOIN = { t: "join", role: "phone" };
const LEAVE = { t: "leave", role: "phone" };

const shared = new RelayStandIn();
relayCases("stand-in", {
    async connect(pathAndQuery) {
        const log: unknown[] = [];
        const socket = new shared.WebSocket("wss://relay.example" + pathAndQuery);
        socket.binaryType = "arraybuffer";
        socket.onmessage = ({ data }) => log.push(logged(data));
        socket.onclose = ({ code }) => log.push(code);
        await settle();
        return Object.assign(socket, { log }) satisfies RelayClient;
    },
    settle
});

describe("joining", () => {
    it("tells the newcomer who is there, newest first, and the others that it came", async () => {
        const { join, desktop } = setup();
        const d = await desktop();
        const p = await join();
        const q = await join();
        expect(news(d, p, q)).toEqual([
            [{ t: "peers", peers: [] }, JOIN, JOIN],
            [{ t: "peers", peers: ["desktop"] }, JOIN],
            [{ t: "peers", peers: ["phone", "desktop"] }]
        ]);
    });
});

describe("messages", () => {
    it("passes frames to everybody else, in order and unchanged, even empty ones", async () => {
        const { join, desktop } = setup();
        const [d, p, q] = [await desktop(), await join(), await join()];
        news(d, p, q);
        const bytes = Uint8Array.of(9, 1, 2, 3, 9);
        p.send(bytes.subarray(1, 4));
        bytes.fill(0);
        p.send(new ArrayBuffer(0));
        d.send(Uint8Array.of(4));
        await settle();
        expect(news(d, p, q)).toEqual([[[1, 2, 3], []], [[4]], [[1, 2, 3], [], [4]]]);
    });

    it("closes the sender of a frame that is too large, and nobody else", async () => {
        expect(MAX_FRAME).toBe(16_777_216);
        const { join, desktop } = setup({ maxFrame: 4 });
        const [d, p] = [await desktop(), await join()];
        news(d, p);
        p.send(new Uint8Array(4));
        p.send(new Uint8Array(5));
        await settle();
        expect(news(d, p)).toEqual([[[0, 0, 0, 0], LEAVE], [1009]]);
    });
});

describe("leaving", () => {
    it("is told to the others, whether closed or cut", async () => {
        const { relay, join, desktop } = setup();
        const [d, p, q] = [await desktop(), await join(), await join()];
        news(d, p, q);
        p.send(Uint8Array.of(7));
        p.close();
        await settle();
        expect(news(d, p)).toEqual([[[7], LEAVE], [1005]]);
        relay.cut(q);
        await settle();
        expect(news(d, q)).toEqual([[LEAVE], [[7], LEAVE, 1006]]);
        p.send(Uint8Array.of(8));
        await settle();
        expect(news(d)).toEqual([[]]);
        expect(relay.look(ID).roles).toEqual(["desktop"]);
    });
});

describe("claim and revoke", () => {
    it("keeps the first well-formed claim of a desktop", async () => {
        const { relay, join, desktop } = setup();
        const [d, p] = [await desktop(), await join()];
        await tell(p, { t: "claim", h: hash("phone") });
        await tell(d, { t: "claim", h: hash(SECRET).toUpperCase() });
        expect(relay.look(ID).owner).toBeUndefined();
        await tell(d, { t: "claim", h: hash(SECRET) });
        await tell(d, { t: "claim", h: hash("later") });
        expect(relay.look(ID).owner).toBe(hash(SECRET));
    });

    it("can close the others late, and passes nothing meanwhile", async () => {
        const { relay, join, desktop } = setup({ lateClose: true });
        const [d, p, q] = [await desktop(), await join(), await join()];
        news(d, p, q);
        await tell(d, { t: "revoke", secret: "" });
        p.send(Uint8Array.of(1));
        await tell(p, "ping");
        expect(news(d, p, q)).toEqual([[{ t: "revoked" }, 4001], [{ t: "revoked" }], [{ t: "revoked" }]]);
        relay.closeRevoked(ID);
        await settle();
        expect(news(p, q)).toEqual([[4001], [4001]]);
    });
});

describe("the client's end", () => {
    it("behaves like a WebSocket", async () => {
        const { relay, join } = setup();
        const socket = new relay.WebSocket(`wss://relay.example/ws/${ID}`);
        expect(socket.readyState).toBe(relay.WebSocket.CONNECTING);
        expect(() => socket.send("ping")).toThrow("Still connecting");
        expect(() => socket.close(1001)).toThrow();
        const events: string[] = [];
        for (const type of ["open", "message", "close"]) {
            socket.addEventListener(type, () => events.push(type));
        }
        await settle();
        expect(socket.readyState).toBe(relay.WebSocket.OPEN);
        (await join()).send(Uint8Array.of(1));
        socket.close(4000);
        expect(socket.readyState).toBe(relay.WebSocket.CLOSING);
        await settle();
        expect(socket.readyState).toBe(relay.WebSocket.CLOSED);
        // peers and join; the frame came after close()
        expect(events).toEqual(["open", "message", "message", "close"]);
    });

    it("can lose and repeat frames when a test asks for it", async () => {
        const { relay, join } = setup();
        const [p, q] = [await join(), await join()];
        news(p, q);
        relay.options.deliver = (frame) => frame[0] === 1 ? [] : [frame, frame];
        p.send(Uint8Array.of(1));
        p.send(Uint8Array.of(2));
        await settle();
        expect(news(q)).toEqual([[[2], [2]]]);
    });
});
