/** What a holder may announce, and what the library makes of it: with a holder that has it, one that has not, and one that lies */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { importKey } from "../app/js/session/crypto.ts";
import { readFeatures } from "../app/js/session/features.ts";
import { MAX_LISTED, MAX_REQUESTS, OPEN_WITHIN } from "../app/js/session/folder.ts";
import { MemoryStorage, SessionClient, type OpenOutcome, type Session, type SessionOptions } from "../app/js/session/index.ts";
import { splitUpdate } from "../app/js/session/split_update.ts";
import { FolderHolder, FOLDER_FEATURES, hashOf, type FolderHolderOptions } from "./support/folder_holder.ts";
import { RelayStandIn, type StandInOptions } from "./support/relay_room.ts";
import { Clock, quiet, testEnvironment, until, vectors } from "./support/session_env.ts";
import { SessionHolder } from "./support/session_holder.ts";

const RELAY = "https://relay.example";

async function join(holder: SessionHolder, options: SessionOptions = {}, storage = new MemoryStorage()) {
    const clock = new Clock();
    const env = testEnvironment(holder.relay, clock);
    if (!await storage.record(holder.id)) {
        await storage.keep({ id: holder.id, relay: RELAY, key: await importKey(env.crypto, holder.key), name: "project", device: "Mac", added: 1 });
    }
    const session = await new SessionClient({ relays: [RELAY], storage, env }).open(holder.id, options);
    const errors: string[] = [];
    session.on("error", ({ code, path }) => errors.push([code, path].filter(Boolean).join(" ")));
    await until(() => session.state === "synced");
    await quiet();
    return { session, clock, storage, errors };
}

async function setup(folder: Record<string, string | number>, options: FolderHolderOptions = {}) {
    const holder = new FolderHolder(new RelayStandIn(), folder, options);
    await quiet();
    return { holder, ...await join(holder) };
}

async function listed(folder: Record<string, string | number>, options: FolderHolderOptions = {}) {
    const world = await setup(folder, options);
    expect(world.session.folder.requestList()).toBe(true);
    await until(() => world.session.folder.list() !== null);
    return world;
}

/** What a session shows of a list that somebody made by hand */
async function handMade(parts: Record<string, unknown>, info: unknown = { count: 1, cut: false }) {
    const holder = new FolderHolder(new RelayStandIn(), {}, { honours: false });
    holder.doc.transact(() => {
        Object.entries(parts).forEach(([key, value]) => holder.list.set(key, value));
        holder.meta.set("listInfo", info);
    });
    await quiet();
    return (await join(holder)).session.folder;
}
const paths = ({ folder }: Session) => folder.list()?.files.map(({ path }) => path);

describe("features", () => {
    it("are the known names of a list, and only with a protocol version", () => {
        const read = (features: unknown, protocol: unknown = 1) => [...readFeatures(protocol, features)];
        expect(read(FOLDER_FEATURES)).toEqual(["split-sync", "save-over-1mb", "file-list", "open-request", "disk-receipts", "disk-watch"]);
        expect(read(["file-list", "file-list", "FILE-LIST", "file-list ", "x".repeat(1e6), 7, null, {}, ["split-sync"], "<b>"])).toEqual(["file-list"]);
        for (const hostile of [undefined, null, "file-list", 5, { 0: "file-list", length: 1 }, [["file-list"]]]) {
            expect(read(hostile)).toEqual([]);
        }
        for (const protocol of [undefined, null, 0, -1, 1.5, "1", NaN, {}]) {
            expect([...readFeatures(protocol, FOLDER_FEATURES)]).toEqual([]);
        }
        expect(read(FOLDER_FEATURES, 2)).toHaveLength(6);
        expect(read([...Array(64).fill("x"), "file-list"])).toEqual([]);
    });

    it("are told when they change, and a holder without them has none", async () => {
        const plain = new SessionHolder(new RelayStandIn());
        await quiet();
        const { session } = await join(plain);
        const heard: string[][] = [];
        session.on("features", (features) => heard.push([...features]));
        expect(session.files.features.size).toBe(0);
        expect(session.folder.requestList()).toBe(false);
        expect(session.folder.list()).toBeNull();
        expect(session.folder.diskState()).toBeNull();
        await expect(session.folder.open("a.txt")).rejects.toMatchObject({ code: "no-such-file" });
        await quiet();
        // The one key that every version gets, and no other
        expect(plain.meta.toJSON()).toEqual({ phoneSeen: true });
        expect(plain.doc.getMap("requests").size).toBe(0);
        plain.doc.transact(() => (plain.meta.set("features", ["disk-receipts"]), plain.meta.set("protocol", 1)));
        await until(() => heard.length > 0);
        plain.meta.set("features", ["disk-receipts", "something-new"]);
        plain.meta.set("features", []);
        await until(() => session.files.features.size === 0);
        expect(heard).toEqual([["disk-receipts"], []]);
    });
});

describe("aceedit's own output (12.1, folder.json)", () => {
    const { asked, final, update } = vectors("folder");
    const byPath = (list: Record<string, unknown[][]>) => Object.values(list).flat().sort(([a], [b]) => String(a) < String(b) ? -1 : 1);

    it("is read as it is meant", async () => {
        const holder = new SessionHolder(new RelayStandIn());
        Y.applyUpdate(holder.doc, Buffer.from(update, "base64"));
        await quiet();
        const { session } = await join(holder);
        expect(session.files.features.size).toBe(6);
        expect(session.folder.list()).toEqual({
            cut: false, refused: 0, files: byPath(final.list).map(([path, size, kind]) => ({ path, size, kind }))
        });
        expect(session.folder.diskState()).toBe("writable");
        for (const path of ["a.txt", "src/main.js"]) {
            expect(session.files.read(path)).toBe(final.files[path]);
            expect(session.folder.receipt(path)).toEqual({ state: "written", hash: await session.folder.hash(path) });
        }
    });

    it("is what the stand-in says to the same requests about the same folder", async () => {
        const holder = new FolderHolder(new RelayStandIn(), {
            "a.txt": "one ü🙂\r\n", "src/main.js": "two\n", "pic.png": 3, "huge.txt": 1_000_001, "fake.txt": 3, ".git/config": "closed"
        });
        holder.meta.set("listFiles", true);
        await quiet();
        for (const [id, request] of Object.entries(asked)) {
            holder.requests.set(id, request);
            await quiet(1);
        }
        holder.files.get("a.txt")!.insert(0, "new ");
        Object.keys(final.files).forEach((path) => holder.save(path));
        const { at: _, ...receipt } = final.disk["a.txt"];
        expect(holder.answers.toJSON()).toEqual(final.answers);
        expect(byPath(holder.list.toJSON())).toEqual(byPath(final.list));
        expect(holder.disk.toJSON()["a.txt"]).toMatchObject(receipt);
        expect(holder.files.toJSON()).toEqual(final.files);
        const { folder: _folder, device: _device, ...meta } = final.meta;
        expect(holder.meta.toJSON()).toEqual(meta);
    });
});

describe("the list", () => {
    it("has the whole folder with sizes and kinds after it was asked for, and follows", async () => {
        const { holder, session } = await setup({ "b.txt": "é", "a/x.png": 5, "big.log": 1_000_001, ".git/config": "secret", "node_modules/m.js": "x" });
        expect(session.folder.list()).toBeNull();
        await quiet();
        expect(holder.meta.has("listFiles")).toBe(false);
        session.folder.requestList();
        await until(() => session.folder.list() !== null);
        expect(session.folder.list()).toEqual({
            cut: false, refused: 0, files: [
                { path: "a/x.png", size: 5, kind: "binary" }, { path: "b.txt", size: 2, kind: "text" }, { path: "big.log", size: 1_000_001, kind: "large" }
            ]
        });
        expect(session.files.files()).toEqual([]);
        expect(session.folder.listed("b.txt")).toMatchObject({ size: 2 });
        expect(session.folder.listed("toString")).toBeNull();
        let news = 0;
        session.on("list", () => news++);
        holder.folder["c.txt"] = "";
        holder.publish();
        await until(() => news > 0);
        expect(paths(session)).toEqual(["a/x.png", "b.txt", "big.log", "c.txt"]);
    });

    it("says that it is cut", async () => {
        const { session } = await listed({ "a": "", "b": "", "c/d": "" }, { mostListed: 2 });
        expect(session.folder.list()).toMatchObject({ cut: true, files: [{ path: "a" }, { path: "b" }] });
    });

    it("leaves out what is no list, no entry or no path that can be used", async () => {
        const good = ["ok.txt", 1, "text"];
        const folder = await handMade({
            0: [good, ["../up", 1, "text"], ["/etc/passwd", 1, "text"], ["a\\b", 1, "text"], ["a\u202eb", 1, "text"], ["a\nb", 1, "text"], ["x".repeat(2000), 1, "text"]],
            1: "no array", 2: { length: 1 }, 3: [null, 5, "ok2.txt", {}, [], [7, 1, "text"], good],
            other: [["odd.txt", -1, "<b>"], ["odd2.txt", "9", null], ["__proto__", 1, "binary"]]
        });
        expect(folder.list()).toEqual({
            cut: false, refused: 6 + 2 + 7, files: [
                { path: "__proto__", size: 1, kind: "binary" }, { path: "odd.txt", size: null, kind: "text" }, { path: "odd2.txt", size: null, kind: "text" },
                { path: "ok.txt", size: 1, kind: "text" }
            ]
        });
    });

    it("keeps no more than the holder promises to send", async () => {
        const many = await handMade({ 0: Array.from({ length: MAX_LISTED + 1 }, (_, i) => [`f${i}`, 1, "text"]) });
        expect(many.list()!.files).toHaveLength(MAX_LISTED);
        expect(many.list()!.cut).toBe(true);
        const long = await handMade({ 0: Array.from({ length: 1_100 }, (_, i) => [`${i}/` + "abcdefghi/".repeat(99) + "x", 1, "text"]) });
        expect(long.list()!.files.length).toBeLessThan(1_010);
        expect(long.list()!.cut).toBe(true);
        const useless = await handMade({ 0: [...Array(3 * MAX_LISTED).fill(["", 1, "text"]), ["late", 1, "text"]] });
        expect(useless.list()).toMatchObject({ files: [], cut: true });
    });

    it("is none if the holder no longer announces it, whatever an earlier one left", async () => {
        const { holder, session } = await listed({ "a.txt": "" });
        holder.meta.set("features", ["split-sync"]);
        await until(() => session.files.features.size === 1);
        expect(session.folder.list()).toBeNull();
        expect(session.folder.listed("a.txt")).toBeNull();
    });

    it("is none without a proper listInfo", async () => {
        for (const info of [null, "yes", 3]) {
            expect((await handMade({ 0: [["a", 1, "text"]] }, info)).list()).toBeNull();
        }
    });
});

describe("opening a file of the list", () => {
    it("brings its text, once for two who ask, and leaves no request", async () => {
        const { holder, session } = await listed({ "a.txt": "one\r\n", "b.txt": "two" });
        expect(await Promise.all([session.folder.open("a.txt"), session.folder.open("a.txt")])).toEqual(["opened", "opened"]);
        expect(session.files.read("a.txt")).toBe("one\r\n");
        expect(session.files.has("b.txt")).toBe(false);
        expect(holder.asked).toEqual(["a.txt"]);
        expect(holder.requests.size).toBe(0);
        expect(await session.folder.open("a.txt")).toBe("opened");
        expect(holder.asked).toHaveLength(1);
    });

    it("uses a new id of the right form each time, and the form of the specification", async () => {
        const { holder, session } = await listed({ "a.txt": "one", "b.txt": "two" });
        holder.slow = true;
        const both = [session.folder.open("a.txt"), session.folder.open("b.txt")];
        await until(() => holder.requests.size === 2);
        const ids = [...holder.requests.keys()];
        expect(new Set(ids).size).toBe(2);
        ids.forEach((id) => expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/));
        expect([...holder.requests.values()]).toEqual(expect.arrayContaining([{ op: "open", path: "a.txt" }, { op: "open", path: "b.txt" }]));
        holder.answerAll();
        expect(await Promise.all(both)).toEqual(["opened", "opened"]);
    });

    it.each<[unknown, OpenOutcome]>([
        ...["bad-request", "bad-path", "skipped", "not-found", "not-text", "too-large", "no-permission", "busy", "limit", "failed"]
            .map((reason): [unknown, OpenOutcome] => [{ ok: false, reason }, reason as OpenOutcome]),
        [{ ok: false, reason: "a new reason" }, "failed"], [{ ok: false, reason: { toString: null } }, "failed"], [{ ok: "true" }, "failed"], ["opened", "failed"], [null, "failed"]
    ])("refused with %j is %s", async (answer, outcome) => {
        const { holder, session } = await listed({ "a.txt": "one" });
        holder.slow = true;
        const opening = session.folder.open("a.txt");
        await until(() => holder.requests.size === 1);
        const [id] = holder.requests.keys();
        holder.settle(id!, answer as Record<string, unknown>);
        expect(await opening).toBe(outcome);
        expect(session.files.has("a.txt")).toBe(false);
    });

    it("asks for nothing that the list does not have", async () => {
        const { holder, session } = await listed({ "a.txt": "one", ".git/config": "secret" });
        for (const path of ["b.txt", ".git/config", "../a.txt", ""]) {
            await expect(session.folder.open(path)).rejects.toMatchObject({ code: "no-such-file" });
        }
        await quiet();
        expect(holder.asked).toEqual([]);
    });

    it("gives up after a time if the feature is announced but not honoured, and withdraws the request", async () => {
        const { holder, session, clock } = await setup({ "a.txt": "one" }, { honours: false });
        // The list of an earlier, newer version
        holder.meta.set("listFiles", true);
        holder.publish();
        await until(() => session.folder.list() !== null);
        let outcome: OpenOutcome | null = null;
        void session.folder.open("a.txt").then((result) => outcome = result);
        await until(() => holder.requests.size === 1);
        await clock.pass(OPEN_WITHIN - 1);
        expect(outcome).toBeNull();
        await clock.pass(1);
        expect(outcome).toBe("no-answer");
        await until(() => holder.requests.size === 0);
        // Shared by the old way meanwhile: no answer is needed then
        const again = session.folder.open("a.txt");
        holder.put("a.txt", "one");
        await until(() => session.files.has("a.txt"));
        await clock.pass(OPEN_WITHIN);
        expect(await again).toBe("opened");
    });

    it("does not believe an answer without the file", async () => {
        const { holder, session, clock } = await listed({ "a.txt": "one" });
        holder.slow = true;
        let outcome: OpenOutcome | null = null;
        void session.folder.open("a.txt").then((result) => outcome = result);
        await until(() => holder.requests.size === 1);
        holder.settle([...holder.requests.keys()][0]!, { ok: true, path: "a.txt" });
        await quiet();
        expect(outcome).toBeNull();
        holder.put("a.txt", "late");
        await until(() => outcome !== null);
        expect(outcome).toBe("opened");
        expect(clock.time).toBeLessThan(1_000_000 + OPEN_WITHIN);
    });

    it("never has more requests waiting than the holder takes, those of others included", async () => {
        const { holder, session } = await listed(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, "x"])));
        holder.slow = true;
        holder.requests.set("somebody_elses_request", { op: "open", path: "f29" });
        await until(() => holder.mostWaiting === 1);
        await quiet();
        const outcomes = Promise.all(Array.from({ length: 25 }, (_, i) => session.folder.open(`f${i}`)));
        await until(() => holder.requests.size === MAX_REQUESTS);
        await quiet();
        expect(holder.mostWaiting).toBe(MAX_REQUESTS);
        holder.answerAll();
        expect((await outcomes).filter((outcome) => outcome === "opened")).toHaveLength(MAX_REQUESTS - 1);
        expect((await outcomes).filter((outcome) => outcome === "busy")).toHaveLength(6);
    });

    it("asks nobody while the holder is away, and ends with the session", async () => {
        const { holder, session } = await listed({ "a.txt": "one", "b.txt": "two" });
        holder.slow = true;
        const opening = session.folder.open("a.txt");
        await until(() => holder.requests.size === 1);
        await session.leave();
        expect(await opening).toBe("ended");
        await until(() => holder.requests.size === 0);
        expect(await session.folder.open("b.txt")).toBe("ended");
        const next = await join(holder);
        holder.line.socket.close();
        await until(() => !next.session.holderPresent);
        expect(await next.session.folder.open("b.txt")).toBe("away");
        expect(holder.requests.size).toBe(0);
    });
});

describe("the disk", () => {
    it("has receipts that are read with care, for shared files only", async () => {
        const { holder, session } = await setup({ "a.txt": "one" });
        holder.put("a.txt", "one ünï🙂");
        holder.save("a.txt");
        await until(() => session.folder.receipt("a.txt") !== null);
        expect(session.folder.receipt("a.txt")).toEqual({ state: "written", hash: await session.folder.hash("a.txt") });
        expect(await session.folder.hash("a.txt")).toBe(hashOf("one ünï🙂"));
        expect(session.folder.diskState()).toBe("writable");
        const read = async (value: unknown) => {
            holder.disk.set("a.txt", value);
            holder.disk.set("nowhere.txt", value);
            await quiet();
            expect(session.folder.receipt("nowhere.txt")).toBeNull();
            return session.folder.receipt("a.txt");
        };
        for (const hostile of [null, "written", { state: "written" }, { state: "written", hash: "x" }, { state: "written", hash: 5 }, { state: "<b>" }, []]) {
            expect(await read(hostile)).toBeNull();
        }
        expect(await read({ state: "pending", more: 1 })).toEqual({ state: "pending" });
        expect(await read({ state: "failed", code: "missing", message: "gone" })).toEqual({ state: "failed", code: "missing", message: "gone" });
        expect(session.folder.failures()).toEqual(["a.txt"]);
        const odd = await read({ state: "failed", code: "new", message: "no\n\u202e" + "x".repeat(500) });
        expect(odd).toMatchObject({ state: "failed", code: "error", message: expect.stringMatching(/^no x+…$/) });
        expect((odd as { message: string }).message).toHaveLength(200);
        for (const state of ["lapsed", "copy", "none", "writable"]) {
            holder.meta.set("diskState", state);
            await until(() => session.folder.diskState() === state);
        }
        holder.meta.set("diskState", "saved");
        await until(() => session.folder.diskState() === null);
    });

    it("is not spoken of by a holder that did not announce it", async () => {
        const { holder, session } = await setup({}, { features: ["split-sync"] });
        holder.put("a.txt", "one");
        holder.save("a.txt");
        holder.meta.set("diskState", "writable");
        await until(() => session.files.has("a.txt"));
        await quiet();
        expect([session.folder.receipt("a.txt"), session.folder.diskState(), session.folder.failures()]).toEqual([null, null, []]);
    });

    it("a receipt alone does not make the whole copy be stored anew after each save", async () => {
        const holder = new FolderHolder(new RelayStandIn(), {});
        holder.put("a.txt", "one");
        await quiet();
        const storage = new MemoryStorage();
        let compactions = 0;
        const { compact } = storage;
        storage.compact = (...given) => (compactions++, compact.apply(storage, given));
        const { session, clock } = await join(holder, {}, storage);
        for (let i = 0; i < 5; i++) {
            holder.save("a.txt");
            await quiet();
            await clock.pass(2_000);
        }
        expect(compactions).toBe(0);
        // Deleted text goes as soon as ever
        holder.files.get("a.txt")!.delete(0, 1);
        await until(() => session.files.read("a.txt") === "ne");
        await clock.pass(1_500);
        expect(compactions).toBe(1);
        holder.save("a.txt");
        await quiet();
        await clock.pass(30_000);
        expect(compactions).toBe(2);
    });
});

describe("limits", () => {
    const big = "x".repeat(1_000_001);

    it("of the old kind stay with a holder that announces nothing", async () => {
        const holder = new SessionHolder(new RelayStandIn());
        for (let i = 0; i < 15; i++) {
            holder.put(`f${i}`, "x".repeat(1_000_000));
        }
        await quiet();
        const { session, errors } = await join(holder);
        expect(errors).toEqual([]);
        expect(() => session.files.create("more", "x")).toThrow(expect.objectContaining({ code: "session-too-large" }));
        expect(() => session.files.write("f0", big)).toThrow(expect.objectContaining({ code: "file-too-large" }));
        holder.put("big", big);
        await until(() => session.files.has("big"));
        expect(errors).toEqual(["file-too-large big", "session-too-large"]);
    });

    it("go with split-sync and save-over-1mb, also if those are learned last", async () => {
        const holder = new FolderHolder(new RelayStandIn(), {}, { features: [] });
        for (let i = 0; i < 16; i++) {
            holder.put(`f${i}`, i ? "x".repeat(1_000_000) : big);
        }
        await quiet();
        const { session, errors } = await join(holder);
        // Not before everything has arrived, but then
        expect(errors).toEqual(["file-too-large f0", "session-too-large"]);
        expect(session.files.files()[0]!.tooLarge).toBe(true);
        holder.meta.set("features", ["split-sync", "save-over-1mb"]);
        await until(() => session.files.features.size === 2);
        expect(session.files.files()[0]!.tooLarge).toBe(false);
        session.files.write("f1", big);
        session.files.create("more", "x");
        expect(session.files.maxFileBytes).toBe(50_000_000);
        expect(() => session.files.create("huge", "x".repeat(50_000_001))).toThrow(expect.objectContaining({ code: "file-too-large" }));
        expect(errors).toHaveLength(2);
    });

    it("a first sync in parts gives no warning on the way", async () => {
        const holder = new FolderHolder(new RelayStandIn(), {});
        await quiet();
        // The parts by hand: files first, what the holder can do last. Each is sent
        // before the next is encrypted, as a holder does: step 2 never overtakes a part
        const answers = holder.sync.bind(holder);
        holder.sync = async (type, content) => {
            if (type !== 1) {
                return answers(type, content);
            }
            const other = new Y.Doc();
            const heard: Uint8Array[] = [];
            other.on("update", (update: Uint8Array) => heard.push(update));
            other.getMap("files").set("big", new Y.Text(big));
            for (const update of heard) {
                await answers(2, update);
            }
            return answers(1, content);
        };
        const { session, errors } = await join(holder);
        expect(session.files.has("big")).toBe(true);
        expect(errors).toEqual([]);
    });
});

describe("large updates", () => {
    /** Several authors, edits in the middle, deletions, a nested map, long texts */
    function history(seed: number) {
        let state = seed;
        const random = (below: number) => (state = state * 48271 % 2147483647) % below;
        const docs = [0, 1, 2].map((i) => Object.assign(new Y.Doc(), { clientID: 100 + i }));
        for (let step = 0; step < 60; step++) {
            const doc = docs[random(3)]!;
            const files = doc.getMap<Y.Text>("files");
            const path = `f${random(4)}`;
            const text = files.get(path);
            if (!text) {
                files.set(path, new Y.Text("🙂é".repeat(random(400))));
            } else if (random(3) || !text.length) {
                text.insert(random(text.length + 1), "añ🙂\r\n".repeat(random(80)));
            } else {
                const at = random(text.length);
                text.delete(at, random(text.length - at) + 1);
            }
            doc.getMap("meta").set("n", step);
            if (!random(4)) {
                const other = docs[random(3)]!;
                Y.applyUpdate(other, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(other)));
            }
        }
        docs.slice(1).forEach((doc) => Y.applyUpdate(docs[0]!, Y.encodeStateAsUpdate(doc)));
        return docs[0]!;
    }
    /** Hashes: a difference in a text of thousands of lines is no message */
    const content = (doc: Y.Doc) => Object.entries({ ...doc.getMap("files").toJSON(), ...doc.getMap("meta").toJSON() })
        .map(([key, value]) => `${key} ${hashOf(String(value))}`).sort();

    it("have the same effect in parts, each of which can be used at once, in any order", () => {
        let parted = 0;
        for (let seed = 1; seed <= 40; seed++) {
            const doc = history(seed);
            const whole = Y.encodeStateAsUpdate(doc);
            const parts = splitUpdate(whole, 1_500);
            parted += Number(parts.length > 2);
            const inTurn = new Y.Doc();
            for (const part of parts) {
                Y.applyUpdate(inTurn, part);
                expect(inTurn.store.pendingStructs).toBeNull();
            }
            expect(content(inTurn)).toEqual(content(doc));
            expect(Y.encodeStateVector(inTurn)).toEqual(Y.encodeStateVector(doc));
            const mixed = new Y.Doc();
            [...parts].reverse().concat(parts[0]!).forEach((part) => Y.applyUpdate(mixed, part));
            expect(content(mixed)).toEqual(content(doc));
        }
        expect(parted).toBe(40);
    });

    it("never show deleted text on the way, if the sender still has it", () => {
        const doc = new Y.Doc({ gc: false });
        const text = new Y.Text();
        doc.getMap("files").set("a", text);
        text.insert(0, "x".repeat(2_000) + "SECRET" + "y".repeat(2_000));
        text.delete(2_000, 6);
        const other = new Y.Doc();
        const parts = splitUpdate(Y.encodeStateAsUpdate(doc), 1_200);
        expect(parts.length).toBeGreaterThan(3);
        for (const part of parts) {
            Y.applyUpdate(other, part);
            expect(String(other.getMap("files").get("a"))).not.toContain("SECRET");
        }
        expect(content(other)).toEqual(content(doc));
    });

    it("cut long texts to size, never through a character, and leave alone what fits", () => {
        const doc = new Y.Doc();
        doc.getMap("files").set("a", new Y.Text("x" + "🙂".repeat(30_000)));
        const whole = Y.encodeStateAsUpdate(doc);
        expect(splitUpdate(whole, whole.length)).toEqual([whole]);
        const parts = splitUpdate(whole, 10_000);
        expect(parts.length).toBeGreaterThan(12);
        expect(Math.max(...parts.map(({ length }) => length))).toBeLessThanOrEqual(10_000);
        const other = new Y.Doc();
        parts.forEach((part) => Y.applyUpdate(other, part));
        expect(content(other)).toEqual(content(doc));
        expect(other.getMap("files").get("a")!.toString()).toBe("x" + "🙂".repeat(30_000));
    });

    /** What an old holder does: it applies each message as it comes, whatever its type */
    async function answersOldHolder(relay: StandInOptions, options: SessionOptions) {
        const holder = new SessionHolder(new RelayStandIn(relay));
        await quiet();
        const { session, errors, storage } = await join(holder, options);
        const texts = Object.fromEntries([0, 1, 2, 3].map((i) => [`f${i}`, String(i).repeat(30_000)]));
        holder.line.socket.close();
        await until(() => !session.holderPresent);
        Object.entries(texts).forEach(([path, text]) => session.files.create(path, text, { offline: true }));
        // Sent to nobody
        await quiet();
        holder.log.length = 0;
        holder.connect();
        await until(() => holder.log.includes("step 2") || errors.length > 0, "the answer");
        await quiet();
        return { holder, session, errors, storage, texts };
    }

    it("an answer to step 1 comes in parts to an old holder, step 2 last, and all arrives", async () => {
        const { holder, errors, texts } = await answersOldHolder({ maxFrame: 60_000 }, { maxFrame: 60_000, maxUpdate: 40_000 });
        expect(errors).toEqual([]);
        expect(Object.fromEntries(Object.keys(texts).map((path) => [path, holder.text(path)]))).toEqual(texts);
        const synced = holder.log.indexOf("step 2");
        expect(holder.log.slice(0, synced).filter((name) => name === "update").length).toBeGreaterThanOrEqual(3);
        expect(holder.log.slice(synced)).not.toContain("update");
    });

    it("one large change of one's own is cut as well", async () => {
        const holder = new SessionHolder(new RelayStandIn({ maxFrame: 60_000 }));
        await quiet();
        const { session, errors } = await join(holder, { maxFrame: 60_000, maxUpdate: 40_000 });
        session.files.create("a.txt", "x".repeat(100_000));
        await until(() => holder.text("a.txt")?.length === 100_000);
        expect(errors).toEqual([]);
    });
});
