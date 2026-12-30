/** Names and cursors: two and three clients of the library, and a holder that knows nothing of them, over the relay stand-in */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { applyAwarenessUpdate, Awareness as Reference, encodeAwarenessUpdate } from "y-protocols/awareness";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { whoIsHere } from "../app/js/fs/session_status.ts";
import { COLORS, displayName, encodeState, MAX_PEERS, MAX_STATE_BYTES } from "../app/js/session/awareness.ts";
import { ALL_PERMISSIONS, type OwnView } from "../app/js/session/index.ts";
import type { LiveText } from "../app/types/fs.ts";
import { hold, join, type OpenDocument, type User } from "./support/live_editor.ts";
import { Clock, quiet, until, vectors, fromHex } from "./support/session_env.ts";
import { base64Url, openWith, type SessionHolder } from "./support/session_holder.ts";

const KIND = 16;
/** Longer than what is put together, sent or received together */
const SOON = 400;
const settle = async (...clocks: Clock[]) => {
    for (const clock of clocks) {
        await clock.pass(SOON);
    }
    await quiet(20);
    for (const clock of clocks) {
        await clock.pass(SOON);
    }
};

/** What a holder without the feature got, by kind; and the states among it */
async function arrived(holder: SessionHolder, from = 0) {
    const key = await crypto.subtle.importKey("raw", Buffer.from(holder.key, "base64url"), "AES-GCM", false, ["decrypt"]);
    const found: { sender: string; id: number; clock: number; state: any; bytes: number }[] = [];
    for (const frame of holder.line.frames.slice(from)) {
        const plain = await openWith(key, frame);
        const decoder = decoding.createDecoder(plain);
        if (decoding.readVarUint(decoder) === KIND) {
            const sender = decoding.readVarString(decoder);
            const inner = decoding.createDecoder(decoding.readVarUint8Array(decoder));
            expect(decoding.readVarUint(inner)).toBe(1);
            found.push({
                sender, id: decoding.readVarUint(inner), clock: decoding.readVarUint(inner),
                state: JSON.parse(decoding.readVarString(inner)), bytes: plain.length
            });
        }
    }
    return found;
}

const forge = (holder: SessionHolder, update: Uint8Array, sender = holder.clientId) => holder.send((encoder) => {
    encoding.writeVarUint(encoder, KIND);
    encoding.writeVarString(encoder, sender);
    encoding.writeVarUint8Array(encoder, update);
});
const forgeState = (holder: SessionHolder, state: unknown, { id = 77, clock = 1, sender }: { id?: number; clock?: number; sender?: string } = {}) =>
    forge(holder, encodeState(id, clock, JSON.stringify(state)), sender);

/** Tells the others of a document that is open, as the editor does */
function show(user: User, name: string, document?: OpenDocument, at: { row: number; column: number } = { row: 0, column: 0 }, from = at) {
    const view = { name, at, from, document };
    user.session.awareness.show((): OwnView => {
        const live = view.document?.live;
        return live?.state !== "live" ? { name: view.name } : {
            name: view.name, file: live.path.slice(1), anchor: live.offset(view.from), head: live.offset(view.at)
        };
    });
    return { view, changed: () => user.session.awareness.changed() };
}

/** Where `user` sees the only other cursor, as [from row, column, to row, column] */
function seen(user: User, live: LiveText) {
    const [peer] = user.session.awareness.peers;
    const cursor = peer && user.session.awareness.cursorOf(peer.id);
    const [from, to] = cursor ? [live.place(cursor.anchor), live.place(cursor.head)] : [];
    return from && to ? [from.row, from.column, to.row, to.column] : null;
}

async function pair(text = "one\ntwo\nthree\n") {
    const holder = await hold({ "a.txt": text, "b.txt": "bee" });
    const [one, two] = [await join(holder), await join(holder)];
    const [mine, theirs] = [await one.open("/a.txt"), await two.open("/a.txt")];
    return { holder, one, two, mine, theirs, settle: () => settle(one.clock, two.clock) };
}

describe("what is sent", () => {
    it("is nothing before the editor says so, then name, colour, kind, file and cursor, and no more", async () => {
        const { holder, one, two, mine, settle } = await pair();
        await settle();
        expect(await arrived(holder)).toEqual([]);
        const { view, changed } = show(one, "Ann", mine, { row: 1, column: 2 });
        await settle();
        const [first, ...rest] = await arrived(holder);
        expect(rest).toEqual([]);
        expect(first!.id).toBe(one.session.yjsClientId);
        expect(Object.keys(first!.state).sort()).toEqual(["color", "cursor", "file", "kind", "name"]);
        expect(first!.state).toMatchObject({ name: "Ann", kind: "device", file: "a.txt", color: one.session.yjsClientId % COLORS });
        expect(Object.keys(first!.state.cursor).sort()).toEqual(["anchor", "head"]);
        expect(first!.bytes).toBeLessThan(400);
        expect(two.session.awareness.peers).toMatchObject([{ name: "Ann", file: "a.txt", kind: "device" }]);
        // Nothing to say
        changed();
        await settle();
        expect(await arrived(holder)).toHaveLength(1);
        // The file is closed
        delete (view as { document?: unknown }).document;
        changed();
        await settle();
        expect((await arrived(holder)).at(-1)!.state).toEqual({ name: "Ann", kind: "device", color: first!.state.color });
        expect(two.session.awareness.peers).toMatchObject([{ name: "Ann", file: null }]);
    });

    it("is at most four states a second, the last one included, and one every ten seconds without a change", async () => {
        const { holder, one, two, mine, settle } = await pair();
        const { view, changed } = show(one, "Ann", mine);
        await settle();
        const before = (await arrived(holder)).length;
        for (let i = 0; i < 100; i++) {
            view.at = view.from = { row: 2, column: i % 5 };
            changed();
            await one.clock.pass(10);
        }
        view.at = view.from = { row: 1, column: 3 };
        changed();
        await settle();
        const during = (await arrived(holder)).length - before;
        expect(during).toBeGreaterThan(2);
        expect(during).toBeLessThanOrEqual(6);
        const { live } = await two.open("/a.txt");
        expect(seen(two, live)).toEqual([1, 3, 1, 3]);
        const { length } = await arrived(holder);
        await one.clock.pass(60_000);
        const beats = (await arrived(holder)).slice(length);
        expect(beats.length).toBeGreaterThanOrEqual(4);
        expect(beats.length).toBeLessThanOrEqual(6);
        const clocks = (await arrived(holder)).map(({ clock }) => clock);
        expect(clocks).toEqual(clocks.map((_, i) => i + 1));
    });

    it("says goodbye on leaving, and is nothing after the end", async () => {
        const { holder, one, two, mine, settle } = await pair();
        const { changed } = show(one, "Ann", mine);
        await settle();
        expect(two.session.awareness.peers).toHaveLength(1);
        expect(two.session.participants).toHaveLength(2);
        // Something is still to be sent
        changed();
        await one.session.leave();
        await settle();
        expect((await arrived(holder)).at(-1)!.state).toBeNull();
        expect(two.session.awareness.peers).toEqual([]);
        // Without waiting until its presence is old
        expect(two.session.participants.map(({ role }) => role)).toEqual(["desktop"]);
        const { length } = holder.line.frames;
        changed();
        one.session.awareness.hide();
        await one.clock.pass(60_000);
        expect(holder.line.frames.length).toBe(length);
        expect(one.clock.waiting).toBe(0);
    });

    it("says goodbye without waiting for anything when the page is hidden for good, and is back if it is not", async () => {
        const { one, two, mine, settle } = await pair();
        const { changed } = show(one, "Ann", mine);
        await settle();
        one.session.awareness.hide();
        await quiet(20);
        await two.clock.pass(SOON);
        expect(two.session.awareness.peers).toEqual([]);
        changed();
        await settle();
        expect(two.session.awareness.peers).toMatchObject([{ name: "Ann", file: "a.txt" }]);
    });

    it("what was to be sent just before the goodbye does not take it back", async () => {
        const { one, two, mine, settle } = await pair();
        const { changed, view } = show(one, "Ann", mine);
        await settle();
        view.name = "Anna";
        // Waits, as the last message is not old enough
        changed();
        one.session.awareness.hide();
        await settle();
        expect(two.session.awareness.peers).toEqual([]);
        changed();
        await settle();
        expect(two.session.awareness.peers).toMatchObject([{ name: "Anna" }]);
    });

    it("is not sent to anybody after a revocation", async () => {
        const { holder, one, two, mine, settle } = await pair();
        show(one, "Ann", mine);
        await settle();
        holder.revoke();
        await until(() => one.session.state === "ended" && two.session.state === "ended");
        expect([one.session.awareness.peers, two.session.awareness.peers]).toEqual([[], []]);
        const { length } = holder.line.frames;
        await one.clock.pass(60_000);
        expect(holder.line.frames.length).toBe(length);
    });

    it("leaves a holder that does not know it as it was", async () => {
        const { holder, one, two, mine, theirs, settle } = await pair();
        show(one, "Ann", mine);
        show(two, "Bob", theirs);
        await settle();
        await one.clock.pass(30_000);
        expect([...holder.meta.keys()].sort()).toEqual(["phoneSeen"]);
        mine.ace.insert({ row: 0, column: 0 }, "x");
        await settle();
        expect(holder.text("a.txt")).toBe("xone\ntwo\nthree\n");
        expect([one.session.state, one.session.holderPresent]).toEqual(["synced", true]);
    });

    it("has the kind that the program gives itself", async () => {
        const holder = await hold({ "a.txt": "" });
        const one = await join(holder, new Clock(), {}, { participant: { kind: "agent", permissions: ALL_PERMISSIONS } });
        const two = await join(holder);
        show(one, "Helper");
        await settle(one.clock, two.clock);
        expect(two.session.awareness.peers).toMatchObject([{ kind: "agent" }]);
    });
});

describe("the others", () => {
    it("are three, each with a colour of its own, and a late one hears of all", async () => {
        const { holder, one, two, settle } = await pair();
        show(one, "Ann");
        show(two, "Bob");
        await settle();
        const three = await join(holder);
        show(three, "Cid");
        const all = [one, two, three];
        for (let i = 0; i < 4; i++) {
            await Promise.all(all.map(({ clock }) => clock.pass(SOON)));
            await quiet(20);
        }
        const names = all.map(({ session }) => session.awareness.peers.map(({ name }) => name).sort());
        expect(names).toEqual([["Bob", "Cid"], ["Ann", "Cid"], ["Ann", "Bob"]]);
        expect(new Set(all.map(({ session }) => session.awareness.own!.color)).size).toBe(3);
        expect(whoIsHere(three.session).map(({ name, you, holder }) => [name, you, holder])).toEqual([
            ["Cid", true, false], ["Unnamed device", false, true], ["Ann", false, false], ["Bob", false, false]
        ]);
    });

    it("keep their colour, and the one with the higher number takes another", async () => {
        const { holder, one: { session, clock } } = await pair();
        session.awareness.show(() => ({ name: "Ann" }));
        await settle(clock);
        const { color } = session.awareness.own!;
        await forgeState(holder, { color }, { id: session.yjsClientId + 1, sender: "higher" });
        await settle(clock);
        expect(session.awareness.own!.color).toBe(color);
        await forgeState(holder, { color }, { id: 1, sender: "lower" });
        await settle(clock);
        expect(session.awareness.own!.color).toBe((color + 1) % COLORS);
        expect((await arrived(holder)).at(-1)!.state.color).toBe((color + 1) % COLORS);
        // No colour is free: it stays
        for (let i = 0; i < COLORS; i++) {
            await forgeState(holder, { color: i }, { id: 10 + i, sender: `s${i}` });
        }
        await quiet(20);
        await settle(clock);
        expect(session.awareness.own!.color).toBe((color + 1) % COLORS);
    });

    it("who have said goodbye are not counted, while others like them stay", async () => {
        const { holder, one, two } = await pair();
        const three = await join(holder);
        show(one, "Ann");
        show(three, "Cid");
        await settle(one.clock, two.clock, three.clock);
        expect(whoIsHere(two.session)).toHaveLength(3);
        await one.session.leave();
        await settle(two.clock);
        expect(whoIsHere(two.session).map(({ name }) => name).sort()).toEqual(["Cid", "Unnamed device"]);
    });

    it("expire after 30 seconds without news, not before", async () => {
        const { one, two, mine, settle } = await pair();
        show(one, "Ann", mine);
        await settle();
        await two.clock.pass(24_000);
        expect(two.session.awareness.peers).toHaveLength(1);
        await two.clock.pass(11_000);
        expect(two.session.awareness.peers).toEqual([]);
        await one.clock.pass(15_000);
        await settle();
        expect(two.session.awareness.peers).toHaveLength(1);
    });

    it("go at once when the relay says that the last device of their kind has left, and stay as long as it may be another", async () => {
        const { holder, one, two } = await pair();
        const three = await join(holder);
        show(one, "Ann");
        show(three, "Cid");
        const all = () => settle(one.clock, two.clock, three.clock);
        await all();
        const names = () => two.session.awareness.peers.map(({ name }) => name).sort();
        expect(names()).toEqual(["Ann", "Cid"]);
        // Cut off, without a goodbye
        await one.offline();
        await quiet(20);
        expect(names()).toEqual(["Ann", "Cid"]);
        await three.offline();
        await quiet(20);
        expect(names()).toEqual([]);
        expect(two.session.participants).toHaveLength(1);
    });

    it("are gone without a connection, and come back with it", async () => {
        const { one, two, mine, settle } = await pair();
        show(one, "Ann", mine);
        await settle();
        await two.offline();
        expect(two.session.awareness.peers).toEqual([]);
        await two.back();
        await settle();
        expect(two.session.awareness.peers).toMatchObject([{ name: "Ann", file: "a.txt" }]);
        await one.offline();
        await one.back();
        await settle();
        expect(two.session.awareness.peers).toMatchObject([{ name: "Ann", file: "a.txt" }]);
    });
});

describe("positions", () => {
    it.each([["LF", "\n"], ["CRLF", "\r\n"]])("stay right after edits above, inside and at the cursor, %s", async (_name, end) => {
        const { one, two, mine, theirs, settle } = await pair(["one", "two 🙂 end", "three", ""].join(end));
        // "🙂 e" is selected
        show(one, "Ann", mine, { row: 1, column: 8 }, { row: 1, column: 4 });
        await settle();
        expect(seen(two, theirs.live)).toEqual([1, 4, 1, 8]);
        // The clock of the one with the cursor stands still from here: nothing new is sent
        theirs.ace.insert({ row: 0, column: 1 }, "🙃\nnew\n");
        await quiet(20);
        expect(seen(two, theirs.live)).toEqual([3, 4, 3, 8]);
        theirs.ace.insert({ row: 3, column: 6 }, "!!");
        expect(seen(two, theirs.live)).toEqual([3, 4, 3, 10]);
        // At its ends: not taken in
        theirs.ace.insert({ row: 3, column: 10 }, "after");
        theirs.ace.insert({ row: 3, column: 4 }, "before");
        expect(seen(two, theirs.live)).toEqual([3, 10, 3, 16]);
        theirs.ace.remove({ start: { row: 0, column: 0 }, end: { row: 3, column: 12 } } as never);
        expect(seen(two, theirs.live)).toEqual([0, 0, 0, 4]);
        theirs.ace.setValue("");
        expect(seen(two, theirs.live) ?? [0, 0, 0, 0]).toEqual([0, 0, 0, 0]);
        expect(seen(one, mine.live)).toBeNull();
    });

    it("at the end of a file and in an empty one", async () => {
        const { one, two, mine, theirs, settle } = await pair("");
        const { view, changed } = show(one, "Ann", mine);
        await settle();
        expect(seen(two, theirs.live)).toEqual([0, 0, 0, 0]);
        mine.ace.insert({ row: 0, column: 0 }, "a\nbc");
        view.at = view.from = { row: 1, column: 2 };
        changed();
        await settle();
        expect(seen(two, theirs.live)).toEqual([1, 2, 1, 2]);
    });

    it("are looked up again when the text they belong to arrives late", async () => {
        const { holder, two, theirs, settle } = await pair("abc");
        const text = holder.files.get("a.txt")!;
        const late: Uint8Array[] = [];
        const { sync } = holder;
        holder.sync = async (_type, update) => void late.push(update);
        text.insert(3, "def");
        holder.sync = sync;
        const place = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 5));
        await forgeState(holder, { name: "Ann", file: "a.txt", cursor: { anchor: place, head: place } });
        await settle();
        expect(seen(two, theirs.live)).toBeNull();
        await sync.call(holder, 2, late[0]!);
        await settle();
        expect(seen(two, theirs.live)).toEqual([0, 5, 0, 5]);
    });
});

describe("hostile states", () => {
    it("have a name of one line, without anything that turns or hides text", () => {
        for (const [name, wanted] of [
            ["  Ann\n\tLee  ", "Ann Lee"], ["a\u202egpj.exe\u202c", "agpj.exe"], ["\u2066x\u2069\u200b\ufeff\u00ad", "x"], ["\u0000\u0007b\u001b[31m", "b [31m"],
            ["<b>&amp;</b>", "<b>&amp;</b>"], ["\ud800x", "x"], [`a${"\u0301".repeat(50)}`, "a\u0301\u0301"], ["\u200b\u2028", ""], [5, ""], [null, ""], [["x"], ""]
        ] as const) {
            expect(displayName(name)).toBe(wanted);
        }
        expect([...displayName("🙂".repeat(1000))]).toHaveLength(40);
        expect(displayName("x".repeat(1_000_000))).toBe("x".repeat(39) + "…");
    });

    it("are read field by field, and what is wrong is left out", async () => {
        const { holder, one: { session, clock } } = await pair();
        let count = 0;
        const read = async (state: unknown) => {
            await forgeState(holder, state, { clock: ++count });
            await settle(clock);
            const [peer] = session.awareness.peers;
            return peer && { name: peer.name, color: peer.color, kind: peer.kind, file: peer.file, cursor: session.awareness.cursorOf(77) };
        };
        const nothing = { name: "", color: 0, kind: "device", file: null, cursor: null };
        expect(await read([])).toBeUndefined();
        expect(await read("text")).toBeUndefined();
        expect(await read({})).toEqual(nothing);
        expect(await read({ name: {}, color: "red", kind: "holder", file: 1, cursor: 2 })).toEqual(nothing);
        for (const color of [-1, COLORS, 1.5, "1", null, "url(x)"]) {
            expect((await read({ color }))!.color).toBe(0);
        }
        expect((await read({ color: COLORS - 1, kind: "person" }))).toMatchObject({ color: COLORS - 1, kind: "person" });
        for (const file of ["../a.txt", "/a.txt", "a//b", "a\u202eb", "x".repeat(2000), ".", ""]) {
            expect(await read({ file })).toEqual(nothing);
        }
        const text = holder.files.get("a.txt")!;
        const good = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 5)) as Record<string, any>;
        const other = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(holder.files.get("b.txt")!, 1));
        const cursorOf = async (position: unknown) => (await read({ file: "a.txt", cursor: { anchor: good, head: position } }))!.cursor;
        expect(await cursorOf(good)).toEqual({ anchor: 5, head: 5 });
        for (const bad of [
            undefined, null, 5, "x", [], {}, other, { tname: "files" }, { ...good, tname: "hacked" }, { item: { client: 1, clock: 999 } },
            { item: { ...good.item, clock: 1e9 } }, { item: { client: -1, clock: 0 } }, { item: { client: "1", clock: 0 } }, { type: { client: 1.5, clock: 0 } },
            { item: good.item, type: 7 }, { type: good.item }
        ]) {
            expect(await cursorOf(bad), JSON.stringify(bad)).toBeNull();
        }
        // A position with a name of its own would have made that
        expect([...(session as unknown as { doc: Y.Doc }).doc.share.keys()]).not.toContain("hacked");
        // No such file
        expect((await read({ file: "none.txt", cursor: { anchor: good, head: good } }))!.cursor).toBeNull();
        expect(whoIsHere(session).find((person) => person.holder)!.file).toBeNull();
        await read({ file: "b.txt" });
        expect(whoIsHere(session).find((person) => person.holder)!.file).toBe("b.txt");
        expect(session.state).toBe("synced");
    });

    it("are bounded in size and number, however many come", async () => {
        const { holder, one: { session, clock } } = await pair();
        await forgeState(holder, { name: "x", more: "y".repeat(MAX_STATE_BYTES) });
        const many = encoding.createEncoder();
        encoding.writeVarUint(many, 10_000);
        for (let id = 1; id <= 10_000; id++) {
            encoding.writeVarUint(many, id);
            encoding.writeVarUint(many, 1);
            encoding.writeVarString(many, "{}");
        }
        await forge(holder, encoding.toUint8Array(many));
        const two = encodeState(5, 1, "{}");
        two[0] = 2;
        await forge(holder, two);
        await settle(clock);
        expect(session.awareness.peers).toEqual([]);
        const known = (session.awareness as unknown as { known: Map<number, unknown> }).known;
        for (let round = 1; round <= 6; round++) {
            for (let i = 0; i < 40; i++) {
                await forgeState(holder, { name: `n${i}` }, { id: round * 1000 + i, sender: `s${round}-${i}` });
            }
            await settle(clock);
            expect(session.awareness.peers).toHaveLength(MAX_PEERS);
            expect(known.size).toBeLessThanOrEqual(2 * MAX_PEERS);
            await clock.pass(36_000);
            expect(session.awareness.peers).toEqual([]);
        }
        // Presence as well
        for (let i = 0; i < 200; i++) {
            await holder.send((encoder) => {
                encoding.writeVarUint(encoder, 1);
                encoding.writeVarString(encoder, "desktop");
                encoding.writeVarString(encoder, `fake${i}`);
            });
        }
        await settle(clock);
        expect(session.participants.length).toBeLessThanOrEqual(64);
    });

    it("cannot speak for this device, nor by a slip for another", async () => {
        const { holder, one, two, mine, settle } = await pair();
        show(one, "Ann", mine);
        await settle();
        const { id, clientId } = two.session.awareness.peers[0]!;
        const names = () => two.session.awareness.peers.map(({ name }) => name);
        // The id of Ann's edits, from another sender; her sender id with another number
        await forgeState(holder, { name: "Eve" }, { id, clock: 50 });
        await forgeState(holder, null, { id, clock: 50 });
        await forgeState(holder, { name: "Eve" }, { id: 77, clock: 50, sender: clientId });
        // The one who receives it
        await forgeState(holder, { name: "Eve" }, { id: two.session.yjsClientId, clock: 50 });
        await forgeState(holder, { name: "Eve" }, { id: 78, clock: 50, sender: (two.session as any).provider.clientId });
        // An old message once more, one with an impossible number, and no sender
        await forgeState(holder, { name: "Eve" }, { id, clock: 1, sender: clientId });
        await forgeState(holder, { name: "Eve" }, { id, clock: 2 ** 33, sender: clientId });
        await forgeState(holder, { name: "Eve" }, { id: 79, sender: "" });
        await forgeState(holder, { name: "Eve" }, { id: 79, sender: "<b>" });
        await settle();
        expect(names()).toEqual(["Ann"]);
        // On purpose it can be done: everybody has the key. What is written here is what the document says
        await forgeState(holder, { name: "Eve" }, { id, clock: 50, sender: clientId });
        await settle();
        expect(names()).toEqual(["Eve"]);
    });

    it("in a flood are told ten times a second at most, and the last one counts", async () => {
        const { holder, one: { session, clock } } = await pair();
        let told = 0;
        session.on("peers", () => told++);
        for (let i = 1; i <= 2000; i++) {
            void forgeState(holder, { name: `n${i}` }, { clock: i });
        }
        await until(() => session.awareness.peers[0]?.name === "n2000");
        expect(told).toBe(0);
        await clock.pass(1000);
        expect(told).toBe(1);
        // The same again is no news
        await forgeState(holder, { name: "n2000" }, { clock: 3000 });
        await settle(clock);
        expect(told).toBe(1);
    });

    it("that are damaged do no harm", async () => {
        const { holder, one: { session, clock } } = await pair();
        for (const bytes of [[], [1], [1, 5], [1, 5, 1], [1, 5, 1, 200], [1, 5, 1, 1, 123], [255, 255, 255, 255, 255, 255, 255, 255, 255, 255]]) {
            await forge(holder, Uint8Array.from(bytes));
        }
        await holder.send((encoder) => encoding.writeVarUint(encoder, KIND));
        await forgeState(holder, { name: "Ann" });
        await settle(clock);
        expect(session.awareness.peers).toMatchObject([{ name: "Ann" }]);
        expect(session.state).toBe("synced");
    });
});

describe("the format", () => {
    it("is that of y-protocols, both ways", () => {
        const [mine, theirs] = [new Reference(new Y.Doc()), new Reference(new Y.Doc())];
        const state = { name: "Ann", color: 1, kind: "device" };
        mine.setLocalState(state);
        const { clock } = mine.meta.get(mine.clientID)!;
        expect(encodeState(mine.clientID, clock, JSON.stringify(state))).toEqual(encodeAwarenessUpdate(mine, [mine.clientID]));
        // It does not take a clock of 0 from somebody new, so the first one is 1
        applyAwarenessUpdate(theirs, encodeState(5, 1, JSON.stringify(state)), null);
        expect(theirs.getStates().get(5)).toEqual(state);
        applyAwarenessUpdate(theirs, encodeState(5, 2, "null"), null);
        expect(theirs.getStates().has(5)).toBe(false);
        mine.destroy();
        theirs.destroy();
    });

    it("is that of the examples", async () => {
        const { document, room, messages } = vectors("awareness") as {
            document: string; room: { key: string }; messages: { what: string; frame: string; plain: string; sender: string; cursor: unknown }[];
        };
        const doc = new Y.Doc();
        Y.applyUpdate(doc, fromHex(document));
        const { Awareness } = await import("../app/js/session/awareness.ts");
        const key = await crypto.subtle.importKey("raw", Buffer.from(room.key, "base64url"), "AES-GCM", false, ["decrypt"]);
        const { environment } = await import("../app/js/session/environment.ts");
        const awareness = new Awareness({
            env: environment({ setTimeout: () => 0 }), doc, clientId: base64Url(new Uint8Array(9)), kind: "device",
            text: (path) => doc.getMap<Y.Text>("files").get(path)!, send: () => {}, prepareLast: () => {}, sendLast: () => {}, changed: () => {}
        });
        expect(messages.map(({ what }) => what)).toEqual(["name only", "file and cursor", "selection", "gone"]);
        for (const { frame, plain, sender, cursor, what } of messages) {
            const opened = await openWith(key, fromHex(frame));
            expect(Buffer.from(opened).toString("hex")).toBe(plain);
            const decoder = decoding.createDecoder(opened);
            expect(decoding.readVarUint(decoder)).toBe(KIND);
            expect(decoding.readVarString(decoder)).toBe(sender);
            awareness.receive(sender, decoding.readVarUint8Array(decoder));
            const [peer] = awareness.peers;
            expect(!!peer, what).toBe(what !== "gone");
            expect(peer ? awareness.cursorOf(peer.id) : null, what).toEqual(cursor);
        }
    });
});
