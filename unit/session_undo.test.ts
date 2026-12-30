/** Undo in open documents of a shared session: each user takes back only their own edits */
import type { Ace } from "ace-builds";
import { describe, expect, it, vi } from "vitest";
import { asOneStep } from "../app/js/lib/undo_step.js";
import { LOCAL_PERSON } from "../app/js/session/index.ts";
import { aceSession, hold, join, type OpenDocument, type User } from "./support/live_editor.ts";
import { random } from "./support/random.ts";
import { RelayStandIn } from "./support/relay_room.ts";
import { Clock, quiet, until } from "./support/session_env.ts";

const settle = () => quiet(20);
const insert = ({ ace }: OpenDocument, row: number, column: number, text: string) => void ace.insert({ row, column }, text);
const remove = ({ ace }: OpenDocument, row: number, column: number, endRow: number, endColumn: number) =>
    void ace.remove({ start: { row, column }, end: { row: endRow, column: endColumn } } as never);
const undo = ({ ace }: OpenDocument, dontSelect?: boolean) => void ace.getUndoManager().undo(ace, dontSelect);
const redo = ({ ace }: OpenDocument, dontSelect?: boolean) => void ace.getUndoManager().redo(ace, dontSelect);
const can = ({ ace }: OpenDocument) => [ace.getUndoManager().canUndo(), ace.getUndoManager().canRedo()];
/** As the editor runs a command */
const command = ({ ace }: OpenDocument, run: () => void) => void asOneStep(ace, undefined, run, undefined);
const selection = ({ ace }: OpenDocument) => {
    const { start, end } = ace.selection.getRange();
    return [start.row, start.column, end.row, end.column];
};
/** The texts that undo goes through, and back again */
function history(document: OpenDocument) {
    const texts: string[] = [];
    while (document.ace.getUndoManager().canUndo()) {
        undo(document);
        texts.push(document.ace.getValue());
    }
    const back: string[] = [];
    while (document.ace.getUndoManager().canRedo()) {
        redo(document);
        back.push(document.ace.getValue());
    }
    expect(back.slice(0, -1).reverse()).toEqual(texts.slice(0, -1));
    return texts;
}

async function pair(text: string) {
    const holder = await hold({ "a.txt": text });
    const [one, two] = [await join(holder), await join(holder)];
    const [mine, theirs] = [await one.open("/a.txt"), await two.open("/a.txt")];
    const equal = async (wanted: string) => {
        await settle();
        // A change goes through the relay and Web Crypto's threads, in a number of turns
        // that nobody knows: on a busy machine more than `settle` waits for. So wait for
        // the three to agree; if they never do, the comparison below says how they differ
        const texts = () => [holder.text("a.txt"), mine.ace.getValue(), theirs.ace.getValue()];
        await until(() => texts().every((text) => text === wanted)).catch(() => undefined);
        expect([holder.text("a.txt"), mine.ace.getValue(), theirs.ace.getValue()]).toEqual([wanted, wanted, wanted]);
    };
    return { holder, one, two, mine, theirs, equal };
}

describe("one's own edits only", () => {
    it.each([["LF", "\n"], ["CRLF", "\r\n"]])("others' edits before, inside and after what is undone stay, %s", async (_name, end) => {
        const { mine, theirs, equal } = await pair(["first", "last", ""].join(end));
        insert(mine, 1, 0, "one 🙂\ntwo ");
        await settle();
        insert(theirs, 0, 0, "BEFORE\n");
        insert(theirs, 2, 2, "IN\nSIDE");
        await settle();
        insert(theirs, 4, 6, "AFTER");
        await equal(["BEFORE", "first", "onIN", "SIDEe 🙂", "two laAFTERst", ""].join(end));
        undo(mine);
        await equal(["BEFORE", "first", "IN", "SIDElaAFTERst", ""].join(end));
        expect(can(mine)).toEqual([false, true]);
        insert(theirs, 0, 0, "é🙃\n");
        await settle();
        redo(mine);
        await equal(["é🙃", "BEFORE", "first", "onIN", "SIDEe 🙂", "two laAFTERst", ""].join(end));
        undo(theirs);
        undo(theirs);
        await equal(["first", "onIN", "SIDEe 🙂", "two last", ""].join(end).replace("first", "BEFORE" + end + "first"));
    });

    it("what somebody typed into text that is put back stays too", async () => {
        const { mine, theirs, two, equal } = await pair("one two three\n");
        await two.offline();
        remove(mine, 0, 4, 0, 8);
        insert(theirs, 0, 6, "X");
        await two.back();
        await equal("one Xthree\n");
        undo(mine);
        await settle();
        const text = mine.ace.getValue();
        await equal(text);
        expect(text.replace("X", "")).toBe("one two three\n");
        redo(mine);
        await equal("one Xthree\n");
    });

    it("a word that was put back by undo, and typed into by somebody else, goes as a whole", async () => {
        const { mine, theirs, equal } = await pair("--\n");
        command(mine, () => insert(mine, 0, 1, "word"));
        for (let times = 0; times < 3; times++) {
            command(mine, () => remove(mine, 0, 1, 0, 5));
            undo(mine);
        }
        await equal("-word-\n");
        insert(theirs, 0, 2, "X");
        insert(theirs, 0, 5, "Y");
        await equal("-wXorYd-\n");
        undo(mine);
        await equal("-XY-\n");
        redo(mine);
        await equal("-wXorYd-\n");
        undo(mine);
        await equal("-XY-\n");
    });

    it("nor is a piece left if that word is reached past a step that has nothing to change, or by redo", async () => {
        const { mine, theirs, equal } = await pair("--\n");
        command(mine, () => insert(mine, 0, 1, "word"));
        command(mine, () => remove(mine, 0, 1, 0, 5));
        undo(mine);
        command(mine, () => insert(mine, 0, 0, "Z"));
        await settle();
        remove(theirs, 0, 0, 0, 1);
        insert(theirs, 0, 3, "X");
        await equal("-woXrd-\n");
        undo(mine);
        await equal("-X-\n");

        const other = await pair("--\n");
        command(other.mine, () => insert(other.mine, 0, 1, "word"));
        command(other.mine, () => remove(other.mine, 0, 1, 0, 5));
        undo(other.mine);
        undo(other.mine);
        redo(other.mine);
        await settle();
        insert(other.theirs, 0, 3, "X");
        await other.equal("-woXrd-\n");
        redo(other.mine);
        await other.equal("-X-\n");
    });

    it("others' edits neither empty the history nor are a step, nor join two steps", async () => {
        const { holder, mine, equal } = await pair("a\n");
        command(mine, () => insert(mine, 0, 1, "1"));
        for (const letter of "xyz") {
            holder.files.get("a.txt")!.insert(0, letter);
            await settle();
        }
        // In the same turn as one of theirs, before ACE's timer
        const typed = vi.spyOn(mine.told, "push").mockImplementationOnce(() => {
            insert(mine, 0, 6, "2");
            return 0;
        });
        holder.files.get("a.txt")!.insert(0, "w");
        await equal("wzyxa12\n");
        typed.mockRestore();
        expect(history(mine)).toEqual(["wzyxa1\n", "wzyxa\n"]);
        await equal("wzyxa12\n");
    });

    it("a change that arrives in the middle of a typed word does not split it", async () => {
        const { holder, mine } = await pair("\n");
        mine.ace.startOperation({ command: { name: "insertstring" }, args: "o" });
        command(mine, () => insert(mine, 0, 0, "o"));
        mine.ace.endOperation();
        const letter = mine.ace.prevOp;
        expect(letter).toMatchObject({ args: "o" });
        await settle();
        holder.files.get("a.txt")!.insert(0, "x");
        await settle();
        // By this ACE knows that the next letter belongs to it
        expect([mine.ace.prevOp, mine.ace.curOp]).toEqual([letter, null]);
        // What ACE does for a letter that belongs to the word
        command(mine, () => {
            mine.ace.mergeUndoDeltas = true;
            insert(mine, 0, 2, "n");
        });
        expect(mine.ace.getValue()).toBe("xon\n");
        expect(history(mine)).toEqual(["x\n"]);
    });

    it("a write to the file by a command of this user is a step, by another device or an agent it is not", async () => {
        const { one, two, mine, equal } = await pair("a\n");
        command(mine, () => insert(mine, 0, 1, "b"));
        await one.fs.writeFile("/a.txt", "written ab\n");
        mine.ace.mergeUndoDeltas = true;
        insert(mine, 0, 0, "c");
        await equal("cwritten ab\n");
        expect(history(mine)).toEqual(["written ab\n", "ab\n", "a\n"]);
        await two.fs.readFile("/a.txt");
        await two.fs.writeFile("/a.txt", "theirs cwritten ab\n");
        await settle();
        expect(history(mine)).toEqual(["theirs written ab\n", "theirs ab\n", "theirs a\n"]);
    });

    it("a write to another file is no step of this one", async () => {
        const holder = await hold({ "a.txt": "a", "b.txt": "b" });
        const one = await join(holder);
        const [a, b] = [await one.open("/a.txt"), await one.open("/b.txt")];
        insert(b, 0, 0, "x");
        expect([can(a), can(b)]).toEqual([[false, false], [true, false]]);
        undo(a);
        expect(b.ace.getValue()).toBe("xb");
        // Nor does it end one
        command(a, () => insert(a, 0, 1, "1"));
        await one.fs.writeFile("/b.txt", "written");
        a.ace.mergeUndoDeltas = true;
        insert(a, 0, 2, "2");
        expect(history(a)).toEqual(["a"]);
    });

    it("what the editor itself changes in reaction to others, or to undo, is no step", async () => {
        const { holder, mine, equal } = await pair("a\n");
        insert(mine, 0, 1, "mine");
        let answers = 1;
        mine.ace.on("change", () => {
            if (answers) {
                answers--;
                insert(mine, 0, 0, "R");
            }
        });
        holder.files.get("a.txt")!.insert(0, "x");
        await equal("Rxamine\n");
        expect(history(mine)).toEqual(["Rxa\n"]);
        answers = 1;
        undo(mine);
        await equal("RRxa\n");
        redo(mine);
        await equal("RRxamine\n");
    });
});

describe("steps", () => {
    it("are those of the commands", async () => {
        const { mine, equal } = await pair("one\ntwo\n");
        const all = () => remove(mine, 0, 0, 2, 0);
        // Cut, then paste, in one turn of the page
        command(mine, all);
        command(mine, () => insert(mine, 0, 0, "new"));
        command(mine, () => insert(mine, 0, 3, "new"));
        expect(history(mine)).toEqual(["new", "", "one\ntwo\n"]);
        // To type over a selection is two changes in ACE
        command(mine, () => mine.ace.replace({ start: { row: 0, column: 0 }, end: { row: 0, column: 3 } } as never, "x"));
        expect(history(mine)[0]).toBe("newnew");
        await equal("xnew");
        undo(mine);
        await equal("newnew");
        undo(mine);
        await equal("new");
        // A new edit after undo: no redo
        command(mine, () => insert(mine, 0, 3, "!"));
        expect(can(mine)).toEqual([true, false]);
        expect(history(mine)).toEqual(["new", "", "one\ntwo\n"]);
    });

    it("go by ACE's word and not by the clock", async () => {
        const { mine } = await pair("");
        command(mine, () => insert(mine, 0, 0, "a"));
        // Yjs would end the step after half a second
        await new Promise((resolve) => setTimeout(resolve, 600));
        command(mine, () => {
            mine.ace.mergeUndoDeltas = true;
            insert(mine, 0, 1, "b");
        });
        command(mine, () => insert(mine, 0, 2, "c"));
        expect(history(mine)).toEqual(["ab", ""]);
    });

    it("a whole text is one, apart from what was typed just before and after", async () => {
        const { mine, equal } = await pair("a  \nb  \nc  \n");
        insert(mine, 0, 0, "1");
        mine.live.setText("1a\nb\nc\nd\n");
        mine.live.setText("1a\nb\nc\nd\ne\n");
        insert(mine, 0, 0, "2");
        expect(history(mine)).toEqual(["1a\nb\nc\nd\ne\n", "1a\nb\nc\nd\n", "1a  \nb  \nc  \n", "a  \nb  \nc  \n"]);
        await equal("21a\nb\nc\nd\ne\n");
        // Two that are combined
        expect(mine.live.combine("21a\nb\nc\nd\nE\n", "21a\nb\nc\nd\ne\n")).toBe(true);
        undo(mine);
        await equal("21a\nb\nc\nd\ne\n");
    });

    it("what somebody else has deleted is no step any more", async () => {
        const { mine, theirs, equal } = await pair("a\n");
        command(mine, () => insert(mine, 0, 0, "1"));
        command(mine, () => insert(mine, 0, 2, "2"));
        await settle();
        remove(theirs, 0, 2, 0, 3);
        await equal("1a\n");
        undo(mine);
        await equal("a\n");
        command(mine, () => insert(mine, 0, 0, "3"));
        await settle();
        remove(theirs, 0, 0, 0, 1);
        await settle();
        const { length } = mine.told;
        undo(mine);
        await equal("a\n");
        // Nothing happened, and nobody is told that something did
        expect(mine.told).toHaveLength(length);
    });

    it("a text that is set through ACE empties the history", async () => {
        const { mine, equal } = await pair("a\n");
        insert(mine, 0, 0, "1");
        mine.ace.setValue("new\n");
        expect(can(mine)).toEqual([false, false]);
        undo(mine);
        await equal("new\n");
        command(mine, () => insert(mine, 0, 0, "1"));
        undo(mine);
        await equal("new\n");
    });
});

describe("cursor and selection", () => {
    it("go to where the change is now, whatever others put above it", async () => {
        const { holder, mine } = await pair("one\ntwo\nthree\n");
        command(mine, () => remove(mine, 1, 0, 1, 3));
        command(mine, () => insert(mine, 2, 5, "!!"));
        mine.ace.selection.moveCursorTo(0, 1);
        holder.files.get("a.txt")!.insert(0, "x\ny\n");
        await settle();
        undo(mine);
        expect(selection(mine)).toEqual([4, 5, 4, 5]);
        undo(mine);
        expect([selection(mine), mine.ace.getTextRange()]).toEqual([[3, 0, 3, 3], "two"]);
        redo(mine);
        expect(selection(mine)).toEqual([3, 0, 3, 0]);
        redo(mine);
        expect(mine.ace.getTextRange()).toBe("!!");
    });

    it("are those of ACE's own undo", async () => {
        const { mine } = await pair("one two\nthree\n");
        const plain = { ...mine, ace: aceSession("one two\nthree\n") };
        const seen = [mine, plain].map((document) => {
            const found: unknown[] = [];
            command(document, () => insert(document, 0, 3, "ab"));
            command(document, () => document.ace.replace({ start: { row: 0, column: 6 }, end: { row: 1, column: 2 } } as never, "x\ny"));
            command(document, () => remove(document, 0, 0, 0, 2));
            for (const act of [undo, undo, undo, redo, redo, redo]) {
                document.ace.selection.moveCursorTo(1, 1);
                document.ace.selection.clearSelection();
                act(document);
                found.push([document.ace.getValue(), selection(document)]);
            }
            document.ace.selection.moveCursorTo(1, 1);
            undo(document, true);
            found.push(document.ace.selection.getCursor());
            return found;
        });
        expect(seen[0]).toEqual(seen[1]);
    });

    it("do not move the view: the editor goes to the change by itself", async () => {
        const holder = await hold({ "a.txt": Array.from({ length: 100 }, (_, i) => `line ${i}\n`).join("") });
        const mine = await (await join(holder)).open("/a.txt", () => ({ lineHeight: 10, height: 200 }));
        command(mine, () => insert(mine, 35, 0, "x\ny\n"));
        mine.ace.setScrollTop(305);
        mine.ace.selection.moveCursorTo(42, 0);
        undo(mine);
        expect([mine.ace.getScrollTop(), selection(mine)]).toEqual([305, [35, 0, 35, 0]]);
    });
});

describe("what others in the editor see", () => {
    it("undo is not to be answered like typing, but is told as a change, and no watcher hears of it", async () => {
        const { one, mine, theirs, equal } = await pair("a\n");
        const [heard, changes, receiving] = [vi.fn(), vi.fn(), [] as boolean[]];
        one.fs.watchFile("/a.txt", heard);
        one.session.on("files", changes);
        insert(mine, 0, 0, "x");
        mine.ace.on("change", () => receiving.push(mine.live.receiving));
        undo(mine);
        redo(mine);
        expect([receiving, mine.told, mine.live.receiving]).toEqual([[true, true], ["received", "received"], false]);
        expect(changes.mock.calls.map(([{ local }]) => local)).toEqual([true, true, true]);
        await equal("xa\n");
        expect(theirs.told).toEqual(["received", "received", "received"]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(heard).not.toHaveBeenCalled();
    });

    it("a shared document is always clean, and gives out no steps to be stored", async () => {
        const { mine } = await pair("a\n");
        insert(mine, 0, 0, "x");
        const manager = mine.ace.getUndoManager();
        expect([manager.isClean(), manager.isAtBookmark(), manager.hasUndo(), manager.hasRedo()]).toEqual([true, true, true, false]);
        expect(JSON.stringify(manager)).toBe("{}");
        manager.fromJSON({ $undoStack: [[{ action: "insert", start: { row: 0, column: 0 }, end: { row: 0, column: 1 }, lines: ["x"] }]] });
        expect(manager.getRevision()).toBe(1);
    });
});

describe("where a history begins and ends", () => {
    const opened = async (typed: (ace: Ace.EditSession) => void, whileWritten?: (ace: Ace.EditSession) => void) => {
        const ace = aceSession("");
        const document: OpenDocument = { ace, live: null as never, told: [] };
        command(document, () => void ace.insert({ row: 0, column: 0 }, "one"));
        command(document, () => typed(ace));
        const saved = ace.getValue();
        const holder = await hold({ "new.txt": saved });
        const one = await join(holder);
        whileWritten?.(ace);
        document.live = one.fs.openLive!("/new.txt", ace, { view: () => null, received() {}, stateChanged() {}, moved() {} });
        document.live.start(saved, true);
        await settle();
        const equal = async (wanted: string) => {
            await settle();
            expect([ace.getValue(), holder.text("new.txt")]).toEqual([wanted, wanted]);
        };
        return { document, holder, equal };
    };

    it("steps from before a new file was shared can be undone and made again, in the right order", async () => {
        const { document, equal } = await opened((ace) => void ace.insert({ row: 0, column: 3 }, " two"), (ace) => {
            ace.markUndoGroup();
            ace.insert({ row: 0, column: 0 }, "0 ");
        });
        await equal("0 one two");
        command(document, () => insert(document, 0, 0, "new "));
        command(document, () => insert(document, 0, 6, "|"));
        const steps = ["new 0 one two", "0 one two", "one two", "one", ""];
        expect(history(document)).toEqual(steps);
        await equal("new 0 |one two");
        expect(history(document)).toEqual(steps);
        // From inside the old steps a new edit goes on, and what was undone is gone
        [1, 2, 3].forEach(() => undo(document));
        command(document, () => insert(document, 0, 3, "!"));
        expect(can(document)).toEqual([true, false]);
        await equal("one! two");
        expect(history(document)).toEqual(["one two", "one", ""]);
    });

    it("they are gone when the text was set through ACE, or the editor answered undo with an edit", async () => {
        const one = await opened((ace) => void ace.insert({ row: 0, column: 3 }, " two"));
        one.document.ace.setValue("one two");
        undo(one.document);
        await one.equal("one two");

        const { document, equal } = await opened((ace) => void ace.insert({ row: 0, column: 3 }, " two"));
        command(document, () => insert(document, 0, 7, "!"));
        let answers = 1;
        document.ace.on("change", () => {
            if (answers) {
                answers--;
                insert(document, 0, 0, "R ");
            }
        });
        undo(document);
        await equal("R one two");
        undo(document);
        await equal("R one two");
    });

    it("the cursor goes to the place of an old step too, not to that of the undo before", async () => {
        const { document } = await opened((ace) => void ace.insert({ row: 0, column: 0 }, "0 "));
        command(document, () => insert(document, 0, 5, "!"));
        undo(document);
        expect(selection(document)).toEqual([0, 5, 0, 5]);
        const receiving: boolean[] = [];
        document.ace.on("change", () => receiving.push(document.live.receiving));
        undo(document);
        // And it is not to be answered like typing either
        expect([selection(document), receiving]).toEqual([[0, 0, 0, 0], [true]]);
    });

    it("nothing is left listening on the session when a text is replaced or closed", async () => {
        const { one, holder, mine } = await pair("a\n");
        const { doc } = one.session.files.text("a.txt") as unknown as { doc: { _observers: Map<string, Set<unknown>> } };
        const listening = () => doc._observers.get("afterTransaction")?.size ?? 0;
        const before = listening();
        holder.put("a.txt", "b\n");
        await settle();
        expect(listening()).toBe(before);
        mine.live.release();
        expect(listening()).toBe(before - 1);
    });

    it("text that undo has changed is kept if somebody replaces the file", async () => {
        const { one, holder, equal } = await pair("a\n");
        await one.fs.writeFile("/a.txt", "written\n");
        // Written by a command, and not typed here
        const mine = await one.open("/a.txt");
        await one.fs.writeFile("/a.txt", "again\n");
        undo(mine);
        await equal("written\n");
        holder.put("a.txt", "other\n");
        await equal("other\n");
        expect(one.copies.get("/a.txt")).toEqual({ text: "written\n" });
    });

    it("they are gone when somebody else has changed the text: they are positions in the old one", async () => {
        const { document, holder, equal } = await opened((ace) => void ace.insert({ row: 0, column: 3 }, " two"));
        command(document, () => insert(document, 0, 7, "!"));
        undo(document);
        undo(document);
        await equal("one");
        holder.files.get("new.txt")!.insert(0, "THEIRS ");
        await settle();
        expect(can(document)).toEqual([false, true]);
        undo(document);
        await equal("THEIRS one");
        redo(document);
        redo(document);
        await equal("THEIRS one two!");
        undo(document);
        undo(document);
        undo(document);
        await equal("THEIRS one");
    });

    it("another text in the place of the old one has a history of its own", async () => {
        const { holder, mine, theirs, equal } = await pair("a\n");
        insert(mine, 0, 0, "mine ");
        await settle();
        holder.put("a.txt", "other\n");
        await equal("other\n");
        expect(can(mine)).toEqual([false, false]);
        undo(mine);
        redo(mine);
        await equal("other\n");
        command(mine, () => insert(mine, 0, 5, " 1"));
        command(mine, () => insert(mine, 0, 0, "2 "));
        insert(theirs, 0, 0, "T");
        await settle();
        expect(history(mine)).toHaveLength(2);
        undo(mine);
        undo(mine);
        await equal("Tother\n");
    });

    it("a removed file has none, nor when it is there again; its first new edit can be undone", async () => {
        const { one, holder, mine, equal } = await pair("a\n");
        insert(mine, 0, 0, "x");
        await settle();
        holder.files.delete("a.txt");
        await settle();
        expect(can(mine)).toEqual([false, false]);
        undo(mine);
        redo(mine);
        expect(mine.ace.getValue()).toBe("xa\n");
        await one.fs.writeChecked("/a.txt", "xa\n", undefined);
        await settle();
        expect(can(mine)).toEqual([false, false]);
        command(mine, () => insert(mine, 0, 0, "y"));
        undo(mine);
        await equal("xa\n");
    });

    it("after the end undo does nothing and throws nothing", async () => {
        const { one, holder, mine } = await pair("a\n");
        insert(mine, 0, 0, "x");
        await settle();
        holder.revoke();
        await one.session.closed;
        expect(can(mine)).toEqual([false, false]);
        undo(mine);
        redo(mine);
        mine.ace.getUndoManager().reset();
        await settle();
        expect([mine.ace.getValue(), holder.text("a.txt")]).toEqual(["xa\n", "xa\n"]);
    });

    it("nor in a project that another tab has deleted, or for who may not write any more", async () => {
        const holder = await hold({ "a.txt": "a\n" });
        let gone = false;
        const permissions = [...LOCAL_PERSON.permissions];
        const one = await join(holder, new Clock(), { gone: () => gone }, { participant: { ...LOCAL_PERSON, permissions } });
        const mine = await one.open("/a.txt");
        insert(mine, 0, 0, "x");
        await settle();
        command(mine, () => insert(mine, 0, 0, "y"));
        undo(mine);
        const taken = permissions.splice(0);
        expect(can(mine)).toEqual([false, false]);
        undo(mine);
        redo(mine);
        await settle();
        expect([mine.ace.getValue(), holder.text("a.txt")]).toEqual(["xa\n", "xa\n"]);
        permissions.push(...taken);
        expect(can(mine)).toEqual([true, true]);
        gone = true;
        undo(mine);
        expect(mine.live.state).toBe("ended");
        await settle();
        expect([mine.ace.getValue(), holder.text("a.txt")]).toEqual(["xa\n", "xa\n"]);
    });

    it("goes on across a lost connection", async () => {
        const { one, holder, mine, theirs, equal } = await pair("a\nb\n");
        command(mine, () => insert(mine, 0, 1, " online"));
        await settle();
        await one.offline();
        command(mine, () => insert(mine, 1, 1, " offline"));
        insert(theirs, 0, 0, "THEIRS ");
        await settle();
        undo(mine);
        undo(mine);
        expect(mine.ace.getValue()).toBe("a\nb\n");
        expect(holder.text("a.txt")).toBe("THEIRS a online\nb\n");
        await one.back();
        await equal("THEIRS a\nb\n");
        redo(mine);
        redo(mine);
        await equal("THEIRS a online\nb offline\n");
    });

    it("half a character that was put right a moment later does not lead undo astray", async () => {
        const { mine, equal } = await pair("a🙂b\nc\n");
        command(mine, () => remove(mine, 0, 1, 0, 2));
        // In the same turn, before the document has been put right
        undo(mine);
        await equal("a🙂b\nc\n");
        redo(mine);
        await equal("a\ufffdb\nc\n");
    });
});

const ROUNDS = 100;

it.each([
    ["two", "LF", "\n", 21], ["two", "CRLF", "\r\n", 22], ["three", "LF", "\n", 23], ["three", "CRLF", "\r\n", 24]
])(`${ROUNDS} rounds of random edits, undo and redo by %s and the holder, %s: nobody's undo touches the others' text`, async (many, _name, end, seed) => {
    const dice = random(seed);
    let faults = false;
    const relay = new RelayStandIn({ deliver: (frame) => faults && !dice(10) ? [] : faults && !dice(10) ? [frame, frame] : [frame] });
    const holder = await hold({ "a.txt": ["-----", "--🙂--", ""].join(end) }, relay);
    const clock = new Clock();
    // Each has letters of their own, so it can be seen whose text it is
    const LETTERS = ["a😀", "b😁", "c😂"];
    const users: (User & OpenDocument & { letters: string })[] = [];
    for (let i = 0; i < (many === "two" ? 2 : 3); i++) {
        const user = await join(holder, clock);
        users.push({ ...user, ...await user.open("/a.txt"), letters: LETTERS[i]! });
    }
    const of = (letters: string, text: string) => [...text].filter((character) => letters.includes(character)).join("");
    const others = (letters: string, text: string) => [...text].filter((character) => !letters.includes(character) && !/[\r\n]/.test(character)).join("");
    const texts = () => [holder.text("a.txt")!, ...users.flatMap((user) => [user.ace.getValue(), user.session.files.read("a.txt")])];
    const counts = { undo: 0, redo: 0, offline: 0, remove: 0, holder: 0 };
    const step = (user: typeof users[number], act: typeof undo) => {
        const before = user.ace.getValue();
        act(user);
        expect(others(user.letters, user.ace.getValue())).toBe(others(user.letters, before));
        counts.offline += user.session.state === "synced" ? 0 : 1;
    };
    for (let round = 0; round < ROUNDS; round++) {
        faults = true;
        for (let turn = 2 + dice(10); turn > 0; turn--) {
            const user = users[dice(users.length)]!;
            const { ace, letters } = user;
            switch (dice(10)) {
                case 0:
                    user.cut();
                    await quiet(1);
                    break;
                case 1:
                    await clock.pass(dice(3000));
                    break;
                case 2: {
                    const starts = [0, ...[...holder.text("a.txt")!.matchAll(/\r\n|./gsu)].map((match) => match.index + match[0].length)];
                    holder.files.get("a.txt")!.insert(starts[dice(starts.length)]!, ["Z", `Z🤖${end}`][dice(2)]!);
                    counts.holder++;
                    break;
                }
                case 3:
                case 4:
                    step(user, undo);
                    counts.undo++;
                    break;
                case 5:
                    step(user, redo);
                    counts.redo++;
                    break;
                case 6: {
                    // Some of one's own letters
                    const row = dice(ace.getLength());
                    const own = [...ace.getLine(row).matchAll(new RegExp(`[${letters}]+`, "gu"))];
                    const found = own[dice(own.length || 1)];
                    if (found) {
                        command(user, () => remove(user, row, found.index, row, found.index + found[0].length));
                        counts.remove++;
                    }
                    break;
                }
                default: {
                    const row = dice(ace.getLength());
                    const characters = [...ace.getLine(row)];
                    const column = characters.slice(0, dice(characters.length + 1)).join("").length;
                    const text = [letters[0]!, letters, `${letters}\n`, `\n${letters}\n${letters}`][dice(4)]!;
                    if (dice(3)) {
                        command(user, () => insert(user, row, column, text));
                    } else {
                        insert(user, row, column, text);
                    }
                }
            }
            expect(ace.getValue(), `round ${round}`).toBe(user.session.files.read("a.txt"));
        }
        if (round % 10 === 9) {
            // All of one's own, and back again
            const user = users[dice(users.length)]!;
            while (user.ace.getUndoManager().canRedo()) {
                step(user, redo);
            }
            const before = user.ace.getValue();
            const back: string[] = [before];
            while (user.ace.getUndoManager().canUndo()) {
                step(user, undo);
                back.push(user.ace.getValue());
            }
            expect(of(user.letters, user.ace.getValue())).toBe("");
            const forth: string[] = [back.at(-1)!];
            while (user.ace.getUndoManager().canRedo()) {
                step(user, redo);
                forth.push(user.ace.getValue());
            }
            // The same way back, but for steps that had nothing left to change
            const different = (all: string[]) => all.filter((text, i) => text !== all[i - 1]);
            expect(different(forth).reverse()).toEqual(different(back));
        }
        faults = false;
        for (let wait = 0; new Set(texts()).size > 1 && wait < 40; wait++) {
            await clock.pass(5_000);
            if (wait % 10 === 9) {
                users[0]!.cut();
            }
        }
        const [first, ...rest] = texts();
        expect(rest, `round ${round}`).toEqual(Array(rest.length).fill(first));
        expect(first).not.toMatch(/\ufffd|\p{Surrogate}/u);
        if (end === "\r\n") {
            expect(first!.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
        }
    }
    expect(Math.min(counts.undo / 50, counts.redo / 30, counts.offline / 5, counts.remove / 10, counts.holder / 30), JSON.stringify(counts)).toBeGreaterThan(1);
}, 120_000);
