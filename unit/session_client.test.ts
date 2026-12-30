/** Clients of app/js/session with each other and with a holder made from the rules, over the relay stand-in */
import * as encoding from "lib0/encoding";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { fromUtf8, importKey, unseal } from "../app/js/session/crypto.ts";
import { MAX_FILE_BYTES, MemoryStorage, SessionClient, type LocalParticipant, type Session, type SessionOptions } from "../app/js/session/index.ts";
import { cleanUpdate } from "../app/js/session/offline_copy.ts";
import { RelayStandIn, type StandInOptions, type StandInSocket } from "./support/relay_room.ts";
import { Clock, fromHex, quiet, testEnvironment, until, vectors } from "./support/session_env.ts";
import { goodPayload, Line, PairingHolder, randomText, SessionHolder } from "./support/session_holder.ts";

const RELAY = "https://relay.example";

class World {
    readonly relay: RelayStandIn;
    readonly clock = new Clock();
    /** All connections, with who made them */
    readonly sockets: { who: string; socket: StandInSocket }[] = [];

    constructor(options: StandInOptions = {}) {
        this.relay = new RelayStandIn(options);
    }

    /** The other end, once it is there */
    async holder(fill?: (holder: SessionHolder) => void) {
        const holder = new SessionHolder(this.relay);
        fill?.(holder);
        await quiet();
        return holder;
    }

    environment(who: string) {
        const { relay, sockets } = this;
        return testEnvironment(relay, this.clock, {
            WebSocket: class extends relay.WebSocket {
                constructor(address: string) {
                    super(address);
                    sockets.push({ who, socket: this });
                }
            } as never
        });
    }

    /** A device that was paired before */
    async client(who: string, { id, key }: { id: string; key: string }, storage = new MemoryStorage()) {
        const env = this.environment(who);
        if (!await storage.record(id)) {
            await storage.keep({ id, relay: RELAY, key: await importKey(env.crypto, key), name: "project", device: "Mac", added: 1 });
        }
        return { storage, client: new SessionClient({ relays: [RELAY], storage, env }) };
    }

    async join(who: string, holder: SessionHolder, options?: SessionOptions, storage?: MemoryStorage) {
        const { client, storage: kept } = await this.client(who, holder, storage);
        const session = await client.open(holder.id, options);
        await until(() => session.state === "synced");
        await quiet();
        return Object.assign(session, { client, kept, log: record(session) });
    }

    latest(who: string) {
        return this.sockets.filter((entry) => entry.who === who).at(-1)!.socket;
    }

    cut(who: string) {
        this.relay.cut(this.latest(who));
    }
}

/** Every event, as name and content; errors as their code */
function record(session: Session) {
    const log: [string, unknown][] = [];
    for (const name of ["state", "files", "info", "ended"] as const) {
        session.on(name, (event) => log.push([name, event]));
    }
    session.on("error", ({ code, path }) => log.push(["error", path ? `${code} ${path}` : code]));
    return log;
}

const errors = (log: [string, unknown][]) => log.filter(([name]) => name === "error").map(([, code]) => code);

describe("aceedit's messages", () => {
    const messages = vectors("messages");
    const content = (doc: Y.Doc) => ({ files: doc.getMap("files").toJSON(), modes: doc.getMap("modes").toJSON(), meta: doc.getMap("meta").toJSON() });

    it("give the document that both had at the end", () => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, fromHex(messages.finalStateAsUpdate));
        expect(content(doc)).toEqual(messages.final);
    });

    it.each(["holder", "joiner"])("each update applied in turn, as the %s received them", (side) => {
        const doc = new Y.Doc();
        for (const { from, plaintext } of messages.messages) {
            const bytes = fromHex(plaintext);
            if (bytes[0] === 0 && bytes[1]! > 0 && (from !== side || bytes[1] === 2 || side === "joiner")) {
                // Kind, sync type, length: the length takes two bytes over 127
                Y.applyUpdate(doc, bytes.subarray(bytes[2]! > 127 ? 4 : 3));
            }
        }
        // The holder's own first step 2 is what it began with
        if (side === "holder") {
            const first = messages.messages.find(({ from, plaintext }: { from: string; plaintext: string }) => from === "holder" && plaintext.startsWith("0001"));
            Y.applyUpdate(doc, fromHex(first.plaintext).subarray(4));
        }
        expect(content(doc)).toEqual(messages.final);
    });

    it("make a session of the library end with that document", async () => {
        const world = new World();
        const { client } = await world.client("us", { id: messages.sessionId, key: messages.key });
        const other = new world.relay.WebSocket(messages.urls[0]);
        await quiet();
        const session = await client.open(messages.sessionId);
        await quiet();
        for (const { from, frame } of messages.messages) {
            other.send(fromHex(frame));
            expect(from).toMatch(/holder|joiner/);
        }
        await until(() => session.state === "synced" && session.files.has("new.txt"));
        expect(Object.fromEntries(session.files.files().map(({ path }) => [path, session.files.read(path)]))).toEqual(messages.final.files);
        expect(session.files.info()).toEqual({ folder: "my-project", device: "Mac · Chrome", active: "src/main.js" });
        expect(session.files.mode("src/main.js")).toBe("ace/mode/typescript");
    });
});

describe("with a holder", () => {
    it("begins with step 1 and presence, answers step 1, and says that it was here", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one\n"));
        const session = await world.join("us", holder);
        expect(holder.log.slice(0, 3)).toEqual(["step 1", "presence phone", "step 2"]);
        expect(holder.meta.get("phoneSeen")).toBe(true);
        expect(holder.meta.has("pullAll")).toBe(false);
        expect(session.files.read("a.txt")).toBe("one\n");
        expect(session.holderPresent).toBe(true);
        expect(session.participants).toEqual([{ clientId: holder.clientId, role: "desktop", kind: null, permissions: ["read", "annotate", "propose", "edit"] }]);
        expect(world.sockets[0]!.socket.url).toBe(`wss://relay.example/ws/${holder.id}?role=phone`);
        const before = holder.log.length;
        await holder.sync(0, Y.encodeStateVector(new Y.Doc()));
        await until(() => holder.log.length > before);
        expect(holder.log.slice(before)).toEqual(["step 2"]);
        session.files.requestAllFiles();
        await until(() => holder.meta.get("pullAll") === true);
    });

    it("carries edits both ways, new files, and says who changed what", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one\ntwo\n"));
        const session = await world.join("us", holder);
        session.log.length = 0;
        session.files.write("a.txt", "one\nTWO\n");
        holder.files.get("a.txt")!.insert(0, "zero\n");
        await until(() => holder.text("a.txt") === "zero\none\nTWO\n" && session.files.read("a.txt") === holder.text("a.txt"));
        session.files.create("dir/new.txt", "x");
        holder.put("b.txt", "");
        await until(() => holder.text("dir/new.txt") === "x" && session.files.has("b.txt"));
        const none = { added: [], removed: [], replaced: [], changed: [], renamed: null };
        expect(session.log).toEqual([
            ["files", { ...none, changed: ["a.txt"], local: true, clients: [session.yjsClientId] }],
            ["files", { ...none, changed: ["a.txt"], local: false, clients: [holder.doc.clientID] }],
            ["files", { ...none, added: ["dir/new.txt"], local: true, clients: [session.yjsClientId] }],
            ["files", { ...none, added: ["b.txt"], local: false, clients: [holder.doc.clientID] }]
        ]);
    });

    it("follows renames, removals and replaced texts", async () => {
        const world = new World();
        const holder = await world.holder((h) => (h.put("a.txt", "one"), h.put("b.txt", "b")));
        const session = await world.join("us", holder);
        const rename = (from: string, to: string) => holder.doc.transact(() => {
            holder.put(to, holder.text(from)!);
            holder.files.delete(from);
            holder.meta.set("lastRename", { from, to });
        });
        const next = async () => {
            session.log.length = 0;
            await until(() => session.log.length > 0);
            const { local, clients, ...change } = session.log[0]![1] as Record<string, unknown>;
            return change;
        };
        const old = session.files.text("a.txt");
        rename("a.txt", "c.txt");
        expect(await next()).toEqual({ added: ["c.txt"], removed: ["a.txt"], replaced: [], changed: [], renamed: { from: "a.txt", to: "c.txt" } });
        expect(session.files.text("c.txt")).not.toBe(old);
        expect(() => session.files.read("a.txt")).toThrow(expect.objectContaining({ code: "no-such-file" }));
        // The old rename is still in the document, and says nothing about this
        holder.files.delete("b.txt");
        expect(await next()).toMatchObject({ removed: ["b.txt"], renamed: null });
        holder.put("c.txt", "another");
        expect(await next()).toMatchObject({ replaced: ["c.txt"], removed: [], added: [] });
        // A rename to a hostile path is only a removal
        rename("c.txt", "../c.txt");
        expect(await next()).toMatchObject({ removed: ["c.txt"], added: [], renamed: null });
    });

    it("ignores unknown kinds, damaged frames and nonsense, and goes on", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const session = await world.join("us", holder);
        const { line } = holder;
        for (const bytes of [[], [9, 1, 2], [16], [0], [0, 0], [0, 0, 5, 1], [0, 1, 2, 255, 255], [0, 2, 3, 1, 1, 1], [0, 7, 0], [1], [1, 3, 120], [1, 200], [2, 1, 1], [255, 255, 255, 255, 255, 255, 255, 255, 255]]) {
            await line.plain(Uint8Array.from(bytes));
        }
        await holder.presence("admin");
        line.socket.send(new Uint8Array(0));
        line.socket.send(new Uint8Array(500));
        line.socket.send("text for the relay, passed on to nobody");
        holder.files.get("a.txt")!.insert(3, " two");
        await until(() => session.files.read("a.txt") === "one two");
        expect(session.state).toBe("synced");
        expect(errors(session.log)).toEqual([]);
        expect(session.participants).toHaveLength(1);
    });

    it("keeps presence and ping going, and sees the holder fall silent, leave and return", async () => {
        const world = new World();
        const holder = await world.holder();
        const session = await world.join("us", holder);
        const seen: boolean[] = [];
        session.on("participants", () => seen.push(session.holderPresent));
        const beats = () => holder.log.filter((entry) => entry === "presence phone").length;
        const before = beats();
        await world.clock.pass(60_000);
        expect(beats() - before).toBe(3);
        // It never sent presence again, though the relay lists it
        expect([session.holderPresent, session.participants, seen]).toEqual([false, [], [false]]);
        await holder.presence();
        await until(() => session.holderPresent);
        holder.line.socket.close();
        await until(() => !session.holderPresent);
        expect(session.state).toBe("synced");
        // Pings keep the connection, though nobody else speaks
        await world.clock.pass(300_000);
        expect(world.sockets).toHaveLength(1);
        holder.connect();
        await until(() => session.holderPresent);
    });

    it("notices a connection that is dead without being closed", async () => {
        const world = new World();
        const holder = await world.holder();
        const session = await world.join("us", holder);
        vi.spyOn(world.latest("us"), "send").mockImplementation(() => {});
        await world.clock.pass(60_000);
        expect(world.sockets).toHaveLength(1);
        await world.clock.pass(30_000);
        expect(world.sockets).toHaveLength(2);
        await until(() => session.state === "synced");
    });

    it("waits longer after each failure, up to ten seconds, and not at all when told that the network is back", async () => {
        const world = new World();
        const holder = await world.holder();
        const session = await world.join("us", holder);
        const real = world.relay.accept.bind(world.relay);
        world.relay.accept = (socket) => socket.finish(1006, "");
        const at: number[] = [];
        session.on("state", (state) => state === "connecting" && at.push(world.clock.time));
        const start = world.clock.time;
        world.cut("us");
        await quiet();
        await world.clock.pass(60_000);
        const waits = at.map((time, i) => time - (at[i - 1] ?? start));
        [500, 500, 1000, 2000, 4000, 8000, 10_000, 10_000].forEach((wait, i) => {
            expect(waits[i]).toBeGreaterThanOrEqual(wait * 0.75);
            expect(waits[i]).toBeLessThanOrEqual(wait * 1.25);
        });
        world.relay.accept = real;
        await until(() => session.state === "offline");
        session.reconnectNow();
        await until(() => session.state === "synced");
    });

    it("says so when the holder is thrown out again and again instead of answering", async () => {
        const world = new World();
        const holder = await world.holder();
        const { client } = await world.client("us", holder);
        holder.line.socket.close();
        await quiet();
        const session = await client.open(holder.id);
        const log = record(session);
        await quiet();
        for (let i = 0; i < 5; i++) {
            const socket = new world.relay.WebSocket(`wss://relay.example/ws/${holder.id}?role=desktop`);
            await quiet();
            world.relay.cut(socket);
            await quiet();
        }
        expect(errors(log)).toEqual(["cannot-sync"]);
        expect(session.state).toBe("syncing");
    });
});

describe("two clients", () => {
    it("merge what both changed offline, without any holder there", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "1\n2\n3\n4\n5\n"));
        const one = await world.join("one", holder);
        const two = await world.join("two", holder);
        holder.line.socket.close();
        world.cut("one");
        world.cut("two");
        await until(() => one.state === "offline" && two.state === "offline");
        one.files.write("a.txt", "one\n2\n3\n4\n5\n");
        two.files.write("a.txt", "1\n2\n3\n4\nfive\n");
        two.files.create("two.txt", "🙂", { offline: true });
        expect(() => one.files.create("x.txt")).toThrow(expect.objectContaining({ code: "not-synced" }));
        await world.clock.pass(2_000);
        await until(() => one.state === "synced" && two.state === "synced" && one.files.has("two.txt"));
        await until(() => one.files.read("a.txt") === two.files.read("a.txt"));
        expect(one.files.read("a.txt")).toBe("one\n2\n3\n4\nfive\n");
        expect(one.files.read("two.txt")).toBe("🙂");
    });

    it("survive lost and repeated frames", async () => {
        let lose = false;
        const world = new World({ deliver: (frame) => lose ? [] : [frame, frame] });
        const holder = await world.holder((h) => h.put("a.txt", "start\n"));
        const one = await world.join("one", holder);
        const two = await world.join("two", holder);
        one.files.write("a.txt", "start\nfirst\n");
        await until(() => two.files.read("a.txt") === "start\nfirst\n");
        lose = true;
        one.files.write("a.txt", "start\nfirst\nlost\n");
        await quiet();
        lose = false;
        one.files.write("a.txt", "start\nfirst\nlost\nlast\n");
        await quiet();
        // Yjs holds back what builds on the lost change
        expect(two.files.read("a.txt")).toBe("start\nfirst\n");
        await world.clock.pass(10_000);
        await until(() => two.files.read("a.txt") === "start\nfirst\nlost\nlast\n");
        await until(() => holder.text("a.txt") === two.files.read("a.txt"));
    });

    it("find a last change that was lost when somebody's step 1 names it", async () => {
        let lose = false;
        const world = new World({ deliver: (frame) => lose ? [] : [frame] });
        const holder = await world.holder((h) => h.put("a.txt", "start\n"));
        const session = await world.join("us", holder);
        lose = true;
        holder.files.get("a.txt")!.insert(0, "lost\n");
        await quiet();
        lose = false;
        await holder.sync(0, Y.encodeStateVector(holder.doc));
        await quiet();
        expect(session.files.read("a.txt")).toBe("start\n");
        await world.clock.pass(10_000);
        await until(() => session.files.read("a.txt") === "lost\nstart\n");
        // And without a hint after a minute, when it asks anyway; not more often
        lose = true;
        holder.files.get("a.txt")!.insert(0, "lost too\n");
        await quiet();
        lose = false;
        const asked = () => holder.log.filter((entry) => entry === "step 1").length;
        const before = asked();
        await world.clock.pass(60_000);
        await until(() => session.files.read("a.txt") === "lost too\nlost\nstart\n");
        await world.clock.pass(120_000);
        expect(asked() - before).toBe(3);
    });

    it("cannot be read or fooled with another key", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "secret"));
        const session = await world.join("us", holder);
        const wrong = randomText(32);
        const stranger = await world.client("stranger", { id: holder.id, key: randomText(32) });
        const other = await stranger.client.open(holder.id);
        const line = new Line(world.relay, holder.id, "phone", wrong);
        await quiet();
        session.files.write("a.txt", "secret!");
        const forged = new Y.Doc();
        forged.getMap("files").set("forged.txt", new Y.Text("x"));
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 0);
        encoding.writeVarUint(encoder, 2);
        encoding.writeVarUint8Array(encoder, Y.encodeStateAsUpdate(forged));
        await line.plain(encoding.toUint8Array(encoder) as Uint8Array<ArrayBuffer>);
        await until(() => holder.text("a.txt") === "secret!");
        await quiet();
        expect([other.state, other.files.files(), session.files.has("forged.txt"), holder.files.has("forged.txt")]).toEqual(["syncing", [], false, false]);
        // It got the frames, and none opens or shows its content
        expect(line.frames.length).toBeGreaterThan(0);
        const key = await importKey(crypto, wrong);
        for (const frame of line.frames) {
            expect(await unseal(crypto, key, frame)).toBeNull();
            expect(Buffer.from(frame).includes("secret")).toBe(false);
        }
        expect(fromUtf8(Uint8Array.of(0xff))).toBeNull();
    });
});

describe("the end of a session", () => {
    it.each([["text", true], ["close", false]])("revoked: record and copy are deleted at once, on the %s", async (_name, lateClose) => {
        const world = new World({ lateClose });
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const session = await world.join("us", holder);
        await session.stored();
        expect([(await session.kept.records()).length, (await session.kept.load(holder.id)).length > 0]).toEqual([1, true]);
        // Not sent and not stored yet
        session.files.write("a.txt", "one more");
        holder.revoke();
        await until(() => session.log.some(([name]) => name === "ended"));
        expect(await session.closed).toBe("revoked");
        expect([await session.kept.records(), await session.kept.load(holder.id)]).toEqual([[], []]);
        expect(session.log.filter(([name]) => name !== "files")).toEqual([["state", "ended"], ["ended", "revoked"]]);
        for (const action of [() => session.files.read("a.txt"), () => session.files.write("a.txt", ""), () => session.files.create("b.txt")]) {
            expect(action).toThrow(expect.objectContaining({ code: "ended" }));
        }
        // For good: nothing connects or is stored again
        world.relay.closeRevoked(holder.id);
        await world.clock.pass(120_000);
        expect(world.sockets).toHaveLength(1);
        expect(world.clock.waiting).toBe(0);
        expect(await session.kept.load(holder.id)).toEqual([]);
        await expect(session.client.open(holder.id)).rejects.toMatchObject({ code: "bad-record" });
    });

    it("revoked while away: learned on the next connection", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const session = await world.join("us", holder);
        await session.leave();
        holder.revoke();
        await quiet();
        expect(await session.kept.records()).toHaveLength(1);
        const again = await session.client.open(holder.id);
        expect(await again.closed).toBe("revoked");
        expect([await session.kept.records(), await session.kept.load(holder.id)]).toEqual([[], []]);
    });

    it("forgotten: record and copy are deleted, open or not", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const session = await world.join("us", holder);
        await session.client.forget(holder.id);
        expect(await session.closed).toBe("forgotten");
        expect([await session.kept.records(), await session.kept.load(holder.id), world.relay.look(holder.id)]).toMatchObject([[], [], { revoked: false, roles: ["desktop"] }]);
        const closed = await world.join("us", holder);
        await closed.leave();
        await closed.client.forget(holder.id);
        expect([await closed.kept.records(), await closed.kept.load(holder.id)]).toEqual([[], []]);
        expect(world.clock.waiting).toBe(0);
    });

    it("forgotten in another tab: ends here too, and does not come back", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const session = await world.join("us", holder);
        await session.kept.remove(holder.id);
        session.files.write("a.txt", "two");
        expect(await session.closed).toBe("forgotten");
        expect(await session.kept.load(holder.id)).toEqual([]);
    });

    it("says when the copy could not be deleted", async () => {
        const world = new World();
        const holder = await world.holder();
        const session = await world.join("us", holder);
        session.kept.remove = () => Promise.reject(new Error("no"));
        holder.revoke();
        await session.closed;
        expect(errors(session.log)).toEqual(["not-deleted"]);
        await expect(session.client.forget(holder.id)).rejects.toThrow("no");
    });

    it("left: the last change is sent and stored, and the session opens again", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const session = await world.join("us", holder);
        expect(await session.client.open(holder.id)).toBe(session);
        session.files.write("a.txt", "one two");
        expect(await session.leave()).toBe("left");
        await until(() => holder.text("a.txt") === "one two");
        expect(world.relay.look(holder.id).roles).toEqual(["desktop"]);
        const again = await session.client.open(holder.id);
        expect(again).not.toBe(session);
        expect(again.files.read("a.txt")).toBe("one two");
        expect(again.yjsClientId).not.toBe(session.yjsClientId);
    });
});

describe("the offline copy", () => {
    it("lets work go on without a connection, and is sent later", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one\n"));
        const session = await world.join("us", holder);
        await session.leave();
        const real = world.relay.accept.bind(world.relay);
        world.relay.accept = (socket) => socket.finish(1006, "");
        const offline = await session.client.open(holder.id);
        offline.files.write("a.txt", "one\ntwo\n");
        expect(await offline.stored()).toBe(true);
        await offline.leave();
        world.relay.accept = real;
        const online = await session.client.open(holder.id);
        expect(online.files.read("a.txt")).toBe("one\ntwo\n");
        await until(() => holder.text("a.txt") === "one\ntwo\n");
    });

    it("has no deleted text soon after, whatever is in memory", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "keep\n"));
        const session = await world.join("us", holder);
        const has = async () => Buffer.concat(await session.kept.load(holder.id)).includes("password");
        session.files.write("a.txt", "keep\npassword\n");
        await session.stored();
        expect(await has()).toBe(true);
        session.files.write("a.txt", "keep\n");
        await session.stored();
        expect(await has()).toBe(true);
        await world.clock.pass(1_500);
        await session.stored();
        expect(await has()).toBe(false);
        expect(await session.kept.load(holder.id)).toHaveLength(1);
        // At once for a page that is being hidden, and when leaving
        session.files.write("a.txt", "keep\npassword\n");
        session.files.write("a.txt", "keep\n");
        await session.flush();
        expect(await has()).toBe(false);
        session.files.write("a.txt", "keep\npassword\n");
        session.files.write("a.txt", "keep\n");
        await session.leave();
        expect(await has()).toBe(false);
    });

    it("keeps what another tab wrote when it is made smaller, and survives damage", async () => {
        const doc = new Y.Doc();
        doc.getMap("files").set("a.txt", new Y.Text("one"));
        const other = new Y.Doc();
        other.getMap("files").set("b.txt", new Y.Text("two"));
        const merged = new Y.Doc();
        Y.applyUpdate(merged, cleanUpdate([Y.encodeStateAsUpdate(doc), Uint8Array.of(1, 2, 3), Y.encodeStateAsUpdate(other)]));
        expect(merged.getMap("files").toJSON()).toEqual({ "a.txt": "one", "b.txt": "two" });

        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const storage = new MemoryStorage();
        await world.client("us", holder, storage);
        await storage.append(holder.id, Uint8Array.of(9, 9, 9));
        const session = await world.join("us", holder, {}, storage);
        expect(session.files.read("a.txt")).toBe("one");
    });

    it("says once when it cannot be written, and catches up when it can", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const session = await world.join("us", holder);
        const { append } = session.kept;
        session.kept.append = () => Promise.reject(new Error("full"));
        session.files.write("a.txt", "one two");
        session.files.write("a.txt", "one two three");
        expect(await session.stored()).toBe(false);
        expect(errors(session.log)).toEqual(["storage"]);
        session.kept.append = append;
        session.files.write("a.txt", "one three");
        await world.clock.pass(1_500);
        expect(await session.stored()).toBe(true);
        const copy = new Y.Doc();
        (await session.kept.load(holder.id)).forEach((update) => Y.applyUpdate(copy, update));
        expect(copy.getMap("files").toJSON()).toEqual({ "a.txt": "one three" });
    });
});

describe("pairing and then opening", () => {
    async function pair(change?: Record<string, unknown>, ephemeral = false, world = new World(), storage = new MemoryStorage()) {
        const client = new SessionClient({ relays: [RELAY], storage, env: world.environment("us") });
        const holder = new PairingHolder(world.relay);
        await quiet();
        const attempt = await client.pair(holder.link, { device: "Linux · jzed" });
        await until(() => holder.hellos.length > 0);
        const payload = goodPayload(change, ephemeral);
        await holder.approve(payload);
        return { world, storage, client, holder, payload, attempt, outcome: await attempt.result };
    }

    it("stores the key in a form that cannot be exported, and nothing as text", async () => {
        const { storage, payload, client, outcome } = await pair();
        expect(outcome.outcome).toBe("approved");
        const [stored] = await storage.records();
        expect(stored).toMatchObject({ id: payload.record.id, relay: RELAY, name: "my-project", device: "Mac · Chrome" });
        expect(Object.keys(stored!).sort()).toEqual(["added", "device", "id", "key", "name", "relay"]);
        await expect(crypto.subtle.exportKey("raw", stored!.key)).rejects.toThrow();
        // What a database makes of it
        const copy = structuredClone(stored!);
        await expect(crypto.subtle.exportKey("jwk", copy.key)).rejects.toThrow();
        expect(Object.values(stored!)).not.toContain(payload.record.key);
        const summaries = await client.sessions();
        expect(summaries).toHaveLength(1);
        expect(summaries[0]).not.toHaveProperty("key");
        await expect(client.pair("https://evil.example/pair/x#y", { device: "" })).rejects.toMatchObject({ code: "unknown-relay" });
    });

    it("keeps a private note in memory only", async () => {
        const { world, storage, client, payload } = await pair({ name: "Private note" }, true);
        const holder = new SessionHolder(world.relay, payload.record.id, payload.record.key);
        holder.put("private.txt", "hush");
        expect(await client.sessions()).toMatchObject([{ id: payload.record.id, ephemeral: true }]);
        const session = await client.open(payload.record.id);
        await until(() => session.files.has("private.txt"));
        session.files.write("private.txt", "hush!");
        expect(await session.stored()).toBe(false);
        expect([await storage.records(), await storage.load(payload.record.id)]).toEqual([[], []]);
        holder.revoke();
        expect(await session.closed).toBe("revoked");
        expect(await client.sessions()).toEqual([]);
    });

    it("does not let another holder take the place of a session", async () => {
        const first = await pair();
        const { id, key } = first.payload.record;
        const again = await pair({ id, key, name: "renamed" }, false, first.world, first.storage);
        expect([again.outcome.outcome, (await first.storage.records()).map(({ name }) => name)]).toEqual(["approved", ["renamed"]]);
        for (const [change, ephemeral] of [[{ id }, false], [{ id, key }, true]] as const) {
            const { outcome, holder } = await pair(change, ephemeral, first.world, first.storage);
            // A private note of the same id is not the stored session either
            expect(outcome).toMatchObject({ outcome: "failed", error: { code: "bad-record" } });
            expect(holder.acks).toEqual([]);
        }
        const env = first.world.environment("us");
        expect((await first.storage.records())[0]!.key.extractable).toBe(false);
        expect(await unseal(env.crypto, (await first.storage.record(id))!.key, await (await import("../app/js/session/crypto.ts")).seal(env.crypto, await importKey(env.crypto, key), new Uint8Array(1)))).toHaveLength(1);
    });

    it("cancelled while it is being stored: is not stored", async () => {
        const world = new World();
        const storage = new MemoryStorage();
        const client = new SessionClient({ relays: [RELAY], storage, env: world.environment("us") });
        const holder = new PairingHolder(world.relay);
        await quiet();
        const attempt = await client.pair(holder.link, { device: "x" });
        await until(() => holder.hellos.length > 0);
        const { keep } = storage;
        storage.keep = async (entry) => {
            attempt.cancel();
            await keep.call(storage, entry);
        };
        await holder.approve(goodPayload());
        expect(await attempt.result).toEqual({ outcome: "cancelled" });
        await quiet();
        expect(await storage.records()).toEqual([]);
        expect(holder.acks).toEqual([]);
    });

    it("refuses a stored session whose server is no longer known", async () => {
        const { storage, payload, world } = await pair();
        const client = new SessionClient({ relays: ["https://other.example"], storage, env: world.environment("us") });
        await expect(client.open(payload.record.id)).rejects.toMatchObject({ code: "unknown-relay" });
    });
});

describe("files", () => {
    it("a letter in a large file is a small change", async () => {
        const world = new World();
        const big = Array.from({ length: 20_000 }, (_, i) => `line ${i} of a large file, ünïcode 🙂\r\n`).join("");
        const holder = await world.holder((h) => h.put("big.txt", big));
        const session = await world.join("us", holder);
        const sizes: number[] = [];
        holder.doc.on("update", (update: Uint8Array) => sizes.push(update.length));
        const changed = big.replace("line 10000 ", "line 10000x ");
        expect(session.files.write("big.txt", changed)).toBe(changed);
        await until(() => holder.text("big.txt") === changed);
        // Two places, given with other line breaks than the file has
        const twice = changed.replace("line 3 ", "line three ").replace("line 19000 ", "line nineteen ");
        session.files.write("big.txt", twice.replaceAll("\r\n", "\n"));
        await until(() => holder.text("big.txt") === twice);
        expect(sizes).toHaveLength(2);
        expect(sizes[0]).toBeLessThan(40);
        expect(sizes[1]).toBeLessThan(120);
        session.files.write("big.txt", twice);
        await quiet();
        expect(sizes).toHaveLength(2);
    });

    it("keep their line breaks, no mark and no half characters", async () => {
        const world = new World();
        const holder = await world.holder((h) => (h.put("crlf.txt", "a\r\nb\r\n"), h.put("mixed.txt", "a\r\nb\nc"), h.put("none.txt", "a")));
        const { files } = await world.join("us", holder);
        expect(files.write("crlf.txt", "a\nnew\nb\n")).toBe("a\r\nnew\r\nb\r\n");
        expect(files.write("mixed.txt", "a\r\nb\nx\nc")).toBe("a\r\nb\nx\r\nc");
        expect(files.write("none.txt", "\ufeffa\nb\ud800")).toBe("a\nb\ufffd");
        await until(() => holder.text("none.txt") === "a\nb\ufffd" && holder.text("mixed.txt") === "a\r\nb\nx\r\nc");
    });

    it("are not written over a change of somebody else, if the caller says what it began with", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one\n"));
        const session = await world.join("us", holder);
        const expected = session.files.read("a.txt");
        holder.files.get("a.txt")!.insert(0, "zero\n");
        await until(() => session.files.read("a.txt") !== expected);
        expect(() => session.files.write("a.txt", "one\ntwo\n", { expected })).toThrow(expect.objectContaining({ code: "changed" }));
        expect(session.files.write("a.txt", "zero\none\ntwo\n", { expected: "zero\none\n" })).toBe("zero\none\ntwo\n");
    });

    it("over the limits are refused here, and reported when somebody else makes them", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "é".repeat(499_999)));
        const session = await world.join("us", holder, { maxSessionBytes: 2_500_000 });
        const { files } = session;
        const refuse = (code: string, action: () => unknown) => expect(action).toThrow(expect.objectContaining({ code }));
        expect(files.write("a.txt", "é".repeat(MAX_FILE_BYTES / 2))).toHaveLength(500_000);
        refuse("file-too-large", () => files.write("a.txt", "é".repeat(500_000) + "x"));
        refuse("file-too-large", () => files.create("b.txt", "x".repeat(MAX_FILE_BYTES + 1)));
        files.create("b.txt", "x".repeat(MAX_FILE_BYTES));
        refuse("session-too-large", () => files.create("c.txt", "x".repeat(500_001)));
        expect(errors(session.log)).toEqual([]);
        await until(() => holder.text("b.txt") !== undefined);
        holder.files.get("a.txt")!.insert(0, "x");
        await until(() => files.files()[0]!.tooLarge);
        holder.files.get("a.txt")!.insert(0, "x");
        await until(() => files.files()[0]!.bytes === 1_000_002);
        expect(errors(session.log)).toEqual(["file-too-large a.txt"]);
        // Making it smaller is always possible, also if it is still too large
        files.write("a.txt", "x" + "é".repeat(500_000));
        expect(files.files()[0]!.tooLarge).toBe(true);
        files.write("a.txt", "é");
        expect(files.files()[0]).toEqual({ path: "a.txt", bytes: 2, tooLarge: false, clash: false });
        holder.put("c.txt", "x".repeat(1_600_000));
        await until(() => files.has("c.txt"));
        expect(errors(session.log)).toEqual(["file-too-large a.txt", "file-too-large c.txt", "session-too-large"]);
    });

    it("too large for one message are an error, not a connection that breaks again and again", async () => {
        const world = new World({ maxFrame: 20_000 });
        const holder = await world.holder();
        const session = await world.join("us", holder, { maxFrame: 20_000 });
        session.files.create("a.txt", "x".repeat(30_000));
        await quiet();
        expect(errors(session.log)).toEqual(["session-too-large"]);
        await world.clock.pass(60_000);
        expect(world.sockets).toHaveLength(1);
        expect(holder.files.size).toBe(0);
    });

    /** What another device may put into the list, and what may be created */
    const LONG = "x".repeat(255);
    it.each<[string, string, boolean, boolean]>([
        // name, path, listed when received, may be created
        ["plain", "src/main.js", true, true],
        ["dots", ".github/a..b/...", true, false],
        ["spaces and other alphabets", "my file/grüße 🙂 日本.txt", true, true],
        ["joined emoji", "👨‍👩‍👧.txt", true, true],
        ["a name of an object's member", "__proto__", true, true],
        ["empty", "", false, false],
        ["parent", "..", false, false],
        ["parent before", "../evil.txt", false, false],
        ["parent inside", "a/../../evil.txt", false, false],
        ["here", "./a.txt", false, false],
        ["absolute", "/etc/passwd", false, false],
        ["two slashes", "a//b", false, false],
        ["slash at the end", "a/", false, false],
        ["Windows drive", "C:\\Windows", false, false],
        ["backslashes", "..\\..\\evil.txt", false, false],
        ["stream of Windows", "a.txt:hidden", false, false],
        ["null", "a\u0000.txt", false, false],
        ["line break", "a\nb", false, false],
        ["upper control character", "a\u0085b", false, false],
        ["line separator", "a\u2028b", false, false],
        ["direction changed", "a\u202etxt.exe", false, false],
        ["markup", "<img src=x>", false, false],
        ["wildcard", "*.txt", false, false],
        ["longest part", LONG, true, true],
        ["part too long", LONG + "x", false, false],
        ["part too long in UTF-8", "é".repeat(128), false, false],
        ["longest path", [LONG, LONG, LONG, LONG].join("/"), true, true],
        ["path too long", [LONG, LONG, LONG, LONG, "a"].join("/"), false, false],
        ["huge", "a/".repeat(500_000) + "a", false, false],
        ["space at the end", "a.txt ", true, false],
        ["dot at the end of a folder", "a./b", true, false]
    ])("with a path that is %s", async (_name, path, listed, creatable) => {
        const world = new World();
        const holder = await world.holder((h) => (h.put("ok.txt", "ok"), h.put(path, "text")));
        const received = await world.join("us", holder);
        expect(received.files.files().map((file) => file.path)).toEqual((listed ? ["ok.txt", path] : ["ok.txt"]).sort());
        expect(received.files.refused()).toHaveLength(listed ? 0 : 1);
        // On the way it would become another path
        expect(() => received.files.create("half \ud800")).toThrow(expect.objectContaining({ code: "bad-path" }));
        expect(received.files.has(path)).toBe(listed);
        for (const { name } of received.files.refused()) {
            expect(name.length).toBeLessThanOrEqual(100);
            expect(name).not.toMatch(/[\p{Cc}\u202e]/u);
        }
        if (!listed) {
            expect(() => received.files.read(path)).toThrow(expect.objectContaining({ code: "bad-path" }));
        }
        const empty = await world.join("them", await world.holder());
        const create = () => empty.files.create(path);
        if (creatable) {
            create();
            expect(empty.files.has(path)).toBe(true);
        } else {
            expect(create).toThrow(expect.objectContaining({ code: "bad-path" }));
            expect(empty.files.files()).toEqual([]);
        }
    });

    it("that differ only in case or Unicode form are listed with a mark, and not created", async () => {
        const world = new World();
        const holder = await world.holder((h) => ["README.md", "readme.md", "caf\u00e9.txt", "cafe\u0301.txt", "alone.txt"].forEach((path) => h.put(path, path)));
        const { files } = await world.join("us", holder);
        expect(files.files().filter(({ clash }) => clash).map(({ path }) => path)).toEqual(["README.md", "cafe\u0301.txt", "caf\u00e9.txt", "readme.md"]);
        // Each keeps its own text
        expect(files.read("readme.md")).toBe("readme.md");
        for (const path of ["alone.txt", "Alone.TXT", "alone.txt/below", "CAFE\u0301.txt"]) {
            expect(() => files.create(path), path).toThrow(expect.objectContaining({ code: "file-exists" }));
        }
        files.create("folder/a.txt");
        for (const path of ["folder", "Folder"]) {
            expect(() => files.create(path), path).toThrow(expect.objectContaining({ code: "file-exists" }));
        }
    });

    it("that are not texts are left out, and hostile information is cleaned", async () => {
        const world = new World();
        const holder = await world.holder((h) => {
            const files = h.files as Y.Map<unknown>;
            files.set("number", 5);
            files.set("map", new Y.Map());
            files.set("xml", new Y.XmlText("x"));
            h.put("object.txt", "ab");
            h.files.get("object.txt")!.insertEmbed(1, { image: "x" });
            h.meta.set("folder", { toString: "x" });
            h.meta.set("device", "Mac\u202e\n<b>");
            h.meta.set("active", "../../etc/passwd");
            h.meta.set("lastRename", 7);
            h.doc.getMap("modes").set("object.txt", "https://evil.example/mode.js");
        });
        const session = await world.join("us", holder);
        expect(session.files.files().map(({ path }) => path)).toEqual(["object.txt"]);
        expect(session.files.refused().map(({ name }) => name).sort()).toEqual(["map", "number", "xml"]);
        expect(session.files.info()).toEqual({ folder: null, device: "Mac <b>", active: null });
        expect(session.files.mode("object.txt")).toBeNull();
        expect(() => session.files.write("object.txt", "abc")).toThrow(expect.objectContaining({ code: "not-plain-text" }));
        expect(() => session.files.read("map")).toThrow(expect.objectContaining({ code: "not-plain-text" }));
        session.log.length = 0;
        holder.meta.set("folder", "site");
        await until(() => session.log.length > 0);
        expect(session.log).toEqual([["info", { folder: "site", device: "Mac <b>", active: null }]]);
    });

    it("are not changed by a participant that may only read or propose", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const participant: LocalParticipant = { kind: "agent", permissions: ["read", "annotate", "propose"] };
        const session = await world.join("agent", holder, { participant });
        expect(session.files.read("a.txt")).toBe("one");
        expect(session.files.origin.participant).toBe(participant);
        for (const action of [() => session.files.write("a.txt", "two"), () => session.files.create("b.txt")]) {
            expect(action).toThrow(expect.objectContaining({ code: "not-permitted" }));
        }
    });

    it("survive a listener that fails", async () => {
        const world = new World();
        const holder = await world.holder((h) => h.put("a.txt", "one"));
        const session = await world.join("us", holder);
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        session.on("files", () => {
            throw new Error("mine");
        });
        let heard = 0;
        const off = session.on("files", () => heard++);
        holder.files.get("a.txt")!.insert(0, "x");
        await until(() => heard === 1);
        expect(error).toHaveBeenCalledOnce();
        error.mockRestore();
        off();
    });
});
