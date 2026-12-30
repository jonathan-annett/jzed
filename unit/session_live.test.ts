/** Open documents bound to the shared text: real ACE documents, the real library, the relay stand-in */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { LOCAL_PERSON } from "../app/js/session/index.ts";
import { aceSession, hold, join, type OpenDocument, type User } from "./support/live_editor.ts";
import { RelayStandIn } from "./support/relay_room.ts";
import { Clock, quiet, until } from "./support/session_env.ts";
import { random } from "./support/random.ts";

const settle = () => quiet(20);
const insert = ({ ace }: OpenDocument, row: number, column: number, text: string) => void ace.insert({ row, column }, text);
const remove = ({ ace }: OpenDocument, row: number, column: number, endRow: number, endColumn: number) =>
    void ace.remove({ start: { row, column }, end: { row: endRow, column: endColumn } } as never);

/** Two users with the file open, and the device that holds it */
async function pair(text: string) {
    const holder = await hold({ "a.txt": text });
    const [one, two] = [await join(holder), await join(holder)];
    const [mine, theirs] = [await one.open("/a.txt"), await two.open("/a.txt")];
    const equal = async (wanted: string) => {
        await settle();
        expect([holder.text("a.txt"), mine.ace.getValue(), theirs.ace.getValue()]).toEqual([wanted, wanted, wanted]);
    };
    return { holder, one, two, mine, theirs, equal };
}

describe("typing", () => {
    it.each([["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"]])("goes both ways, %s", async (_name, end) => {
        const { mine, theirs, equal } = await pair(["one", "two 🙂", "three", ""].join(end));
        insert(mine, 1, 6, "!\nnew");
        await equal(["one", "two 🙂!", "new", "three", ""].join(end));
        insert(theirs, 0, 0, "é🙃\n");
        remove(theirs, 1, 1, 2, 4);
        await equal(["é🙃", "o🙂!", "new", "three", ""].join(end));
        remove(mine, 0, 0, 4, 0);
        await equal("");
        insert(mine, 0, 0, "x");
        await equal("x");
    });

    it("opening a file changes nothing in it, also if its line breaks are mixed, and typing hits the right place", async () => {
        const text = "a\r\nb\nc\rd\r\ne";
        const { holder, one, theirs, mine } = await pair(text);
        await settle();
        expect(holder.text("a.txt")).toBe(text);
        // The first to come has only said that somebody is there
        expect(holder.log.filter((entry) => entry === "update")).toHaveLength(1);
        insert(mine, 3, 1, "1");
        insert(theirs, 4, 0, "2\n");
        remove(mine, 1, 0, 2, 0);
        await settle();
        expect(holder.text("a.txt")).toBe("a\r\nc\rd1\r\n2\r\ne");
        holder.files.get("a.txt")!.insert(9, "3");
        await settle();
        expect(await one.fs.readFile("/a.txt")).toBe("a\r\nc\rd1\r\n32\r\ne");
        for (const { ace } of [mine, theirs]) {
            expect(ace.getDocument().getAllLines()).toEqual(["a", "c", "d1", "32", "e"]);
        }
    });

    it("line breaks that are put together or torn apart by others are followed", async () => {
        const { holder, mine, theirs } = await pair("a\r\nb\r\nc");
        const shared = holder.files.get("a.txt")!;
        const lines = async (...wanted: string[]) => {
            await settle();
            expect([mine, theirs].map(({ ace }) => ace.getDocument().getAllLines())).toEqual([wanted, wanted]);
        };
        shared.insert(2, "x");
        await lines("a", "x", "b", "c");
        shared.delete(2, 1);
        await lines("a", "b", "c");
        shared.delete(5, 1);
        await lines("a", "b", "c");
        shared.insert(5, "\n");
        await lines("a", "b", "c");
        // Here: what is left between two breaks goes, and they are one
        shared.insert(2, "x");
        await settle();
        remove(mine, 1, 0, 1, 1);
        await lines("a", "b", "c");
        insert(theirs, 2, 0, "2");
        await settle();
        expect(holder.text("a.txt")).toBe("a\r\nb\r\n2c");
    });

    it("never sends half a character, and no side keeps one", async () => {
        const { holder, one, mine, theirs, equal } = await pair("a🙂b🙂c");
        const sent = vi.fn();
        one.session.on("files", sent);
        remove(mine, 0, 1, 0, 2);
        await equal("a\ufffdb🙂c");
        insert(mine, 0, 4, "x");
        await equal("a\ufffdb\ufffdx\ufffdc");
        insert(theirs, 0, 0, "\ud83d");
        await equal("\ufffda\ufffdb\ufffdx\ufffdc");
        insert(theirs, 0, 1, "👨‍👩‍👧é");
        await equal("\ufffd👨‍👩‍👧éa\ufffdb\ufffdx\ufffdc");
        remove(theirs, 0, 1, 0, 9);
        await equal("\ufffdéa\ufffdb\ufffdx\ufffdc");
        expect(sent).toHaveBeenCalled();
        expect(holder.text("a.txt")).not.toMatch(/\p{Surrogate}/u);
    });

    it("is one update per edit, and nothing comes back as an echo", async () => {
        const { holder, one, mine, theirs, equal } = await pair("a\nb\n");
        const changes = vi.fn();
        one.session.on("files", changes);
        const deltas = [mine, theirs].map(({ ace }) => {
            const heard = vi.fn();
            ace.on("change", heard);
            return heard;
        });
        const before = holder.log.filter((entry) => entry === "update").length;
        for (const letter of "abc") {
            insert(mine, 1, 0, letter);
        }
        await equal("a\ncbab\n");
        expect(changes).toHaveBeenCalledTimes(3);
        expect(holder.log.filter((entry) => entry === "update").length - before).toBe(3);
        expect(deltas.map((heard) => heard.mock.calls.length)).toEqual([3, 3]);
        expect(mine.told).toEqual([]);
        expect(theirs.told).toEqual(["received", "received", "received"]);
        expect([mine, theirs].map(({ live }) => live.receiving)).toEqual([false, false]);
    });

    it("what the editor changes in reaction to others is sent as an edit made here", async () => {
        const { holder, mine, theirs, equal } = await pair("a\nb\n");
        let once = true;
        mine.ace.on("change", () => {
            if (once) {
                once = false;
                insert(mine, 0, 0, "reaction ");
            }
        });
        holder.files.get("a.txt")!.insert(2, "x");
        await equal("reaction a\nxb\n");
        expect(theirs.live.state).toBe("live");
        // Also in reaction to an edit made here: the first is sent first
        let again = true;
        mine.ace.on("change", () => {
            if (again) {
                again = false;
                insert(mine, 0, 0, "line\n");
            }
        });
        insert(mine, 1, 1, "y");
        await equal("line\nreaction a\nxyb\n");
    });
});

describe("the cursor and the view", () => {
    it("stay at the text they are at", async () => {
        const { holder, mine } = await pair("one\ntwo\nthree\n");
        const shared = holder.files.get("a.txt")!;
        mine.ace.selection.setRange({ start: { row: 1, column: 0 }, end: { row: 1, column: 3 } } as never);
        shared.insert(0, "zero\n");
        await settle();
        expect(mine.ace.getTextRange()).toBe("two");
        // Not taken into the selection, where the next key would delete it
        shared.insert(12, "!");
        shared.insert(9, "?");
        await settle();
        expect(mine.ace.getValue()).toBe("zero\none\n?two!\nthree\n");
        expect(mine.ace.getTextRange()).toBe("two");
    });

    it("also where the letters are the same: the place of a change is not guessed", async () => {
        const { holder, mine } = await pair("aaaa\n");
        mine.ace.selection.moveCursorTo(0, 2);
        holder.files.get("a.txt")!.insert(0, "a");
        await settle();
        expect(mine.ace.selection.getCursor()).toEqual({ row: 0, column: 3 });
    });

    it("a new file can be typed in while it is being shared: nothing jumps, and undo goes on", async () => {
        const holder = await hold({ "new.txt": "ab" });
        const one = await join(holder);
        const ace = aceSession("ab");
        ace.insert({ row: 0, column: 1 }, "typed");
        ace.selection.moveCursorTo(0, 3);
        const live = one.fs.openLive!("/new.txt", ace, { view: () => null, received() {}, stateChanged() {}, moved() {} });
        live.start("ab", true);
        await settle();
        expect([ace.getValue(), holder.text("new.txt")]).toEqual(["atypedb", "atypedb"]);
        expect(ace.selection.getCursor()).toEqual({ row: 0, column: 3 });
        ace.getUndoManager().undo(ace);
        await settle();
        expect([ace.getValue(), holder.text("new.txt")]).toEqual(["ab", "ab"]);
    });

    it("the line of the cursor stays where it is on the screen, or the first one if the cursor is not in view", async () => {
        const holder = await hold({ "a.txt": Array.from({ length: 100 }, (_, i) => `line ${i}\n`).join("") });
        const one = await join(holder);
        const { ace } = await one.open("/a.txt", () => ({ lineHeight: 10, height: 200 }));
        ace.setScrollTop(305);
        ace.selection.moveCursorTo(40, 2);
        const shared = holder.files.get("a.txt")!;
        const lines = async (at: number, text: string) => {
            shared.insert(shared.toString().indexOf(`line ${at}\n`), text);
            await settle();
            return ace.getScrollTop();
        };
        expect(await lines(3, "x\nx\n")).toBe(325);
        // Between the first line shown and the cursor
        expect(await lines(35, "x\n")).toBe(335);
        expect(await lines(41, "x\nx\n")).toBe(335);
        ace.selection.moveCursorTo(0, 0);
        ace.setScrollTop(335);
        expect(await lines(35, "x\n")).toBe(335);
        expect(await lines(1, "x\n")).toBe(345);
        shared.delete(0, shared.toString().indexOf("line 4\n"));
        await settle();
        expect(ace.getScrollTop()).toBe(345 - 70);
    });
});

describe("at file level", () => {
    it("no watcher hears of what is typed here, but of what others and other commands write", async () => {
        const { one, holder, mine, equal } = await pair("a\n");
        const heard = vi.fn();
        one.fs.watchFile("/a.txt", heard);
        insert(mine, 0, 0, "x");
        mine.live.setText("xb\n");
        await settle();
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(heard).not.toHaveBeenCalled();
        // The same origin, but not the document
        await one.fs.writeFile("/a.txt", "written\n");
        await equal("written\n");
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
        holder.files.get("a.txt")!.insert(0, "y");
        await equal("ywritten\n");
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
        // A save that is under way does not cover the edits after it
        await one.fs.writeChecked("/a.txt", "saved\n", "ywritten\n");
        insert(mine, 0, 0, "z");
        await equal("zsaved\n");
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(heard).toHaveBeenCalledTimes(2);
    });

    it("what is on the screen counts as seen: a file can be replaced through the filesystem", async () => {
        const { one, holder, equal } = await pair("a\n");
        holder.files.get("a.txt")!.insert(0, "x");
        await settle();
        await one.fs.writeFile("/a.txt", "new\n");
        await equal("new\n");
    });

    it("without the library's tools there is no binding", async () => {
        const one = await join(await hold({ "a.txt": "x" }), new Clock(), { tools: undefined });
        expect(one.fs.openLive).toBeUndefined();
    });
});

describe("whole texts", () => {
    it("are put in as the smallest change, and what a colleague types meanwhile survives", async () => {
        const { one, two, mine, theirs, equal } = await pair("function a() {\nreturn 1\n}\n\nfunction b() {\n}\n");
        await two.offline();
        insert(theirs, 4, 14, "\n    return 2;");
        const update = vi.fn();
        one.session.on("files", update);
        mine.live.setText("function a() {\n    return 1;\n}\n\nfunction b() {\n}\n");
        expect(update).toHaveBeenCalledTimes(1);
        await two.back();
        await equal("function a() {\n    return 1;\n}\n\nfunction b() {\n    return 2;\n}\n");
    });

    it("keep CRLF, although the text comes with LF", async () => {
        const { mine, equal } = await pair("a\r\nb\r\n");
        mine.live.setText("a\nb\nc\n");
        await equal("a\r\nb\r\nc\r\n");
        mine.live.setText("");
        mine.live.setText("x\ny");
        await equal("x\r\ny");
    });

    it("an older text is combined with what the file has now, or refused", async () => {
        const { mine, holder, equal } = await pair("1\n2\n3\n4\n5\n");
        holder.files.get("a.txt")!.insert(0, "one ");
        await settle();
        expect(mine.live.combine("1\n2\n3\n4\nfive\n", "1\n2\n3\n4\n5\n")).toBe(true);
        await equal("one 1\n2\n3\n4\nfive\n");
        expect(mine.live.combine("first\n2\n3\n4\n5\n", "1\n2\n3\n4\n5\n")).toBe(false);
        expect(mine.live.combine("something", undefined)).toBe(false);
        expect(mine.live.combine("one 1\n2\n3\n4\nfive\n", undefined)).toBe(true);
        await equal("one 1\n2\n3\n4\nfive\n");
    });
});

describe("another text in the place of the old", () => {
    it("a file that somebody replaced is followed, and text typed here is kept in this browser", async () => {
        const { one, two, holder, mine, theirs, equal } = await pair("a\nb\n");
        insert(mine, 0, 0, "mine ");
        await settle();
        holder.put("a.txt", "other\nb\n");
        await equal("other\nb\n");
        expect([...one.copies]).toEqual([["/a.txt", { text: "mine a\nb\n" }]]);
        expect(one.troubles).toEqual([{ kind: "replaced", path: "/a.txt" }]);
        // Who typed nothing has lost nothing
        expect([...two.copies, ...two.troubles]).toEqual([]);
        insert(theirs, 0, 0, "1");
        insert(mine, 1, 0, "2");
        await equal("1other\n2b\n");
    });

    it("two that create the same file have one of the texts, and the other is kept", async () => {
        const holder = await hold({ "other": "x" });
        const [one, two] = [await join(holder), await join(holder)];
        await Promise.all([one.offline(), two.offline()]);
        const documents: OpenDocument[] = [];
        for (const [user, text] of [[one, "from one"], [two, "from two"]] as const) {
            user.session.files.create("new.txt", text, { offline: true });
            const document = await user.open("/new.txt");
            // As the session manager binds a file that it has just created
            document.live.release();
            const live = user.fs.openLive!("/new.txt", document.ace, { view: () => null, received() {}, stateChanged() {}, moved() {} });
            live.start(text, true);
            documents.push({ ...document, live });
        }
        await one.back();
        await two.back();
        await settle();
        const text = holder.text("new.txt")!;
        const texts = documents.map(({ ace }) => ace.getValue());
        expect(texts).toEqual([text, text]);
        const kept = [...one.copies.values(), ...two.copies.values()].map((copy) => copy.text);
        expect([text, ...kept].sort()).toEqual(["from one", "from two"]);
        insert(documents[0]!, 0, 0, "1");
        insert(documents[1]!, 0, 0, "2");
        await settle();
        expect(holder.text("new.txt")).toMatch(/^(12|21)from/);
    });

    it("a file that is removed stays on the screen, takes no more edits, and is live again when it comes back", async () => {
        const { one, two, holder, mine, theirs, equal } = await pair("a\r\n");
        insert(mine, 0, 1, "!");
        await settle();
        holder.files.delete("a.txt");
        await settle();
        expect([mine, theirs].map(({ ace, live, told }) => [ace.getValue(), live.state, live.readOnly, told.at(-1)]))
            .toEqual(Array(2).fill(["a!\r\n", "removed", true, "removed"]));
        expect(one.troubles).toEqual([{ kind: "removed", path: "/a.txt", kept: true }]);
        expect(two.troubles).toEqual([{ kind: "removed", path: "/a.txt", kept: false }]);
        expect(one.copies.get("/a.txt")).toEqual({ text: "a!\r\n" });
        insert(theirs, 0, 0, "nowhere");
        await settle();
        expect(holder.files.has("a.txt")).toBe(false);
        await one.fs.writeChecked("/a.txt", mine.ace.getValue(), undefined);
        await equal("a!\r\n");
        expect([mine, theirs].map(({ live, told }) => [live.state, live.readOnly, told.at(-1)])).toEqual(Array(2).fill(["live", false, "live"]));
        expect(one.troubles.at(-1)).toEqual({ kind: "restored", path: "/a.txt" });
    });

    it("a rename is told once, and the text goes on under the new name", async () => {
        const { one, two, holder, mine, theirs } = await pair("a\n");
        await one.offline();
        insert(mine, 0, 0, "unsent ");
        holder.doc.transact(() => {
            holder.files.delete("a.txt");
            holder.put("b.txt", "a\n");
            holder.meta.set("lastRename", { from: "a.txt", to: "b.txt" });
        });
        await settle();
        expect([theirs.told, theirs.live.state]).toEqual([["moved /b.txt"], "ended"]);
        expect([...two.troubles, ...two.copies]).toEqual([]);
        await one.back();
        expect(mine.told).toEqual(["moved /b.txt"]);
        expect([...one.copies]).toEqual([["/b.txt", { text: "unsent a\n" }]]);
        expect(one.troubles).toEqual([{ kind: "replaced", path: "/b.txt" }]);
    });

    it("a new name that is not opened counts as removed", async () => {
        const { holder, mine } = await pair("a\n");
        holder.doc.transact(() => {
            holder.files.delete("a.txt");
            holder.put(".git/config", "a\n");
            holder.meta.set("lastRename", { from: "a.txt", to: ".git/config" });
        });
        await settle();
        expect(mine.told).toEqual(["removed"]);
    });

    it("changes that were loaded from an earlier visit and never sent are kept too", async () => {
        const holder = await hold({ "a.txt": "a\n" });
        const one = await join(holder);
        await one.offline();
        await one.fs.writeChecked("/a.txt", "unsent\n", "a\n");
        await one.session.stored();
        await one.session.leave();
        const { SessionFs } = await import("../app/js/fs/session_fs.ts");
        const { textEdits, undoManager, wellFormed } = await import("../app/js/session/index.ts");
        const session = await one.client.open(holder.id);
        expect(session.state).not.toBe("synced");
        const kept = vi.fn();
        const fs = new SessionFs(session, {
            state: { read: async () => undefined, write: async () => {} }, tools: { textEdits, undoManager, wellFormed },
            recovery: { keep: kept, drop() {}, list: async () => [], discard: async () => {} }
        });
        const document = aceSession("unsent\n");
        const live = fs.openLive!("/a.txt", document, { view: () => null, received() {}, stateChanged() {}, moved() {} });
        live.start("unsent\n");
        holder.put("a.txt", "replaced\n");
        one.network(true);
        session.reconnectNow();
        await until(() => session.state === "synced");
        await settle();
        expect(document.getValue()).toBe("replaced\n");
        expect(kept).toHaveBeenCalledExactlyOnceWith("/a.txt", "unsent\n", undefined);
    });

    it("an entry that is not only text is not bound, or let go of", async () => {
        const { one, holder, mine } = await pair("a\n");
        holder.files.get("a.txt")!.insertEmbed(1, { image: "x" });
        await settle();
        expect([mine.live.state, mine.ace.getValue()]).toEqual(["removed", "a\n"]);
        const document = aceSession("a\n");
        const live = one.fs.openLive!("/a.txt", document, { view: () => null, received() {}, stateChanged() {}, moved() {} });
        expect(() => live.start("a\n")).toThrow(/more than text/);
        live.release();
        insert({ ace: document, live, told: [] }, 0, 0, "x");
        await settle();
        expect(holder.text("a.txt")).toBe("a\n");
    });
});

describe("offline and the end", () => {
    it("edits made offline by both are sent and combined", async () => {
        const { one, two, mine, theirs, equal } = await pair("a\nb\n");
        await Promise.all([one.offline(), two.offline()]);
        insert(mine, 0, 1, " mine 🙂");
        insert(theirs, 1, 1, " theirs");
        await settle();
        expect(theirs.ace.getValue()).toBe("a\nb theirs\n");
        await one.back();
        await two.back();
        await equal("a mine 🙂\nb theirs\n");
    });

    it("after the end nothing is sent, and the text stays to be read", async () => {
        const { one, holder, mine } = await pair("a\n");
        insert(mine, 0, 0, "x");
        await settle();
        const { doc } = holder.files.get("a.txt")! as { doc: Y.Doc };
        holder.revoke();
        await one.session.closed;
        const state = Y.encodeStateAsUpdate(doc);
        expect([mine.live.state, mine.live.readOnly, mine.told.at(-1)]).toEqual(["ended", true, "ended"]);
        insert(mine, 0, 0, "y");
        mine.live.setText("z");
        await settle();
        expect(holder.text("a.txt")).toBe("xa\n");
        expect(Y.encodeStateAsUpdate(doc)).toEqual(state);
        expect(mine.ace.getValue()).toBe("z");
    });

    it("a project that another tab has deleted sends nothing more, not even one key", async () => {
        const holder = await hold({ "a.txt": "a\n" });
        let gone = false;
        const one = await join(holder, new Clock(), { gone: () => gone });
        const mine = await one.open("/a.txt");
        insert(mine, 0, 0, "x");
        await settle();
        gone = true;
        insert(mine, 0, 0, "SECRET");
        expect(mine.live.state).toBe("ended");
        expect(await one.session.closed).toBe("left");
        await settle();
        expect(holder.text("a.txt")).toBe("xa\n");
    });

    it("a participant that may not write sees all and sends nothing", async () => {
        const holder = await hold({ "a.txt": "a\n" });
        const one = await join(holder, new Clock(), {}, { participant: { ...LOCAL_PERSON, permissions: ["read"] } });
        const mine = await one.open("/a.txt");
        expect(mine.live.readOnly).toBe(true);
        insert(mine, 0, 0, "x");
        await settle();
        expect([mine.ace.getValue(), holder.text("a.txt")]).toEqual(["a\n", "a\n"]);
        holder.files.get("a.txt")!.insert(0, "b");
        await settle();
        expect(mine.ace.getValue()).toBe("ba\n");
    });

    it("a document that is released is left alone", async () => {
        const { holder, mine } = await pair("a\n");
        mine.live.release();
        insert(mine, 0, 0, "x");
        holder.files.get("a.txt")!.insert(0, "y");
        await settle();
        expect([mine.ace.getValue(), holder.text("a.txt")]).toEqual(["xa\n", "ya\n"]);
        expect(mine.told).toEqual([]);
    });
});

const PIECES = ["a", "word ", "é", "e\u0301", "🙂", "👨‍👩‍👧", "\u{1fa42}", "\n", "\n\n", "line\n", "{\n    x;\n}\n"];
const ROUNDS = 200;

it.each([["LF", "\n", 11], ["CRLF", "\r\n", 12]])(`${ROUNDS} rounds of random edits by three, %s, with undo, lost frames and time offline`, async (_name, end, seed) => {
    const dice = random(seed);
    let faults = false;
    const relay = new RelayStandIn({ deliver: (frame) => faults && !dice(10) ? [] : faults && !dice(10) ? [frame, frame] : [frame] });
    const holder = await hold({ "a.txt": ["first", "second 🙂", "third", ""].join(end) }, relay);
    const clock = new Clock();
    const users: (User & OpenDocument)[] = [];
    for (let i = 0; i < 2; i++) {
        const user = await join(holder, clock);
        users.push({ ...user, ...await user.open("/a.txt") });
    }
    /** A place that does not cut a character. "e" and its accent may be cut: they are two */
    const place = ({ ace }: OpenDocument) => {
        const row = dice(ace.getLength());
        const characters = [...ace.getLine(row)];
        return { row, column: characters.slice(0, dice(characters.length + 1)).join("").length };
    };
    const piece = () => PIECES[dice(PIECES.length)]!;
    const counts = { edits: 0, undos: 0, offline: 0, third: 0, whole: 0 };
    const texts = () => [holder.text("a.txt")!, ...users.flatMap((user) => [user.ace.getValue(), user.session.files.read("a.txt")])];
    for (let round = 0; round < ROUNDS; round++) {
        faults = true;
        for (let step = 1 + dice(8); step > 0; step--) {
            const user = users[dice(2)]!;
            const { ace, live, session } = user;
            switch (dice(10)) {
                case 0:
                    user.cut();
                    await quiet(1);
                    break;
                case 1:
                    await clock.pass(dice(3000));
                    break;
                case 2:
                    await quiet(1);
                    break;
                case 3: {
                    const shared = holder.files.get("a.txt")!;
                    const starts = [0, ...[...holder.text("a.txt")!.matchAll(/\r\n|./gsu)].map((match) => match.index + match[0].length)];
                    const [from, to] = [dice(starts.length), dice(starts.length)].sort((a, b) => a - b) as [number, number];
                    holder.doc.transact(() => {
                        shared.delete(starts[from]!, starts[Math.min(to, from + 3)]! - starts[from]!);
                        shared.insert(starts[from]!, piece().replaceAll("\n", end));
                    });
                    counts.third++;
                    break;
                }
                case 4:
                    ace.getUndoManager().undo(ace);
                    counts.undos++;
                    break;
                case 5:
                    live.setText(ace.getValue().replace(/word|line|first/, piece()));
                    counts.whole++;
                    break;
                case 6: {
                    const [a, b] = [place(user), place(user)];
                    const [start, stop] = a.row < b.row || a.row === b.row && a.column < b.column ? [a, b] : [b, a];
                    ace.remove({ start, end: dice(4) && start.row !== stop.row ? { row: start.row, column: ace.getLine(start.row).length } : stop } as never);
                    counts.edits++;
                    break;
                }
                default:
                    ace.insert(place(user), piece());
                    counts.edits++;
                    counts.offline += session.state === "synced" ? 0 : 1;
            }
            // The document and the shared text here are never apart
            expect(ace.getValue(), `round ${round}`).toBe(session.files.read("a.txt"));
        }
        faults = false;
        for (let wait = 0; new Set(texts()).size > 1 && wait < 40; wait++) {
            await clock.pass(5_000);
            if (wait % 10 === 9) {
                // aceedit asks for what it missed only when somebody joins
                users[0]!.cut();
            }
        }
        const [first, ...others] = texts();
        expect(others, `round ${round}`).toEqual(Array(4).fill(first));
        expect(first).not.toMatch(/\ufffd|\p{Surrogate}/u);
        if (first!.length > 3000) {
            users[0]!.live.setText("again\n");
        }
    }
    // That each kind of step really took part. How many edits fall into a time offline depends on
    // when the connections come back, which is real time: 14 to 41 were seen over runs of one seed
    expect(Math.min(counts.edits / ROUNDS, counts.undos / 30, counts.offline / 5, counts.third / 30, counts.whole / 30), JSON.stringify(counts)).toBeGreaterThan(1);
    if (end === "\r\n") {
        expect(texts()[0]!.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    }
}, 120_000);
