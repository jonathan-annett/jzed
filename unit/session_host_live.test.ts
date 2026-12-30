/** An open document of the host, bound to the shared text, while a guest types and other programs write the file */
import { describe, expect, it, vi } from "vitest";
import { LiveDocument, type LiveTrouble } from "../app/js/fs/session_live.ts";
import { textEdits, undoManager, wellFormed } from "../app/js/session/host.ts";
import type { FakeFile } from "./fake_fs.ts";
import { HostWorld } from "./support/host_world.ts";
import { aceSession } from "./support/live_editor.ts";
import { random as numbers } from "./support/random.ts";
import { quiet, until } from "./support/session_env.ts";

/** As `session_hosting.ts` binds it */
async function open(text: string, typed = text) {
    const world = new HostWorld();
    const held = await world.hold({ "a.txt": text });
    await held.open("a.txt");
    const document = aceSession(typed);
    const troubles: LiveTrouble[] = [];
    const kept: string[] = [];
    const live = new LiveDocument("/a.txt", document, { view: () => null, received() {}, stateChanged() {}, moved() {} }, {
        textEdits, wellFormed, undoManager, text: (path) => held.files.text(path.slice(1)), origin: held.files.origin, ours: (_path, change) => change(),
        mayChange: () => true, answered: () => true, keep: (_path, text) => void kept.push(text), report: (trouble) => void troubles.push(trouble), released() {}
    });
    held.on("files", (change) => live.filesChanged({ ...change, renamed: null }));
    live.start(text);
    const guest = await world.join();
    await until(() => guest.files.has("a.txt"));
    return { world, held, guest, document, live, troubles, kept, file: world.root.entries.get("a.txt") as FakeFile };
}

describe("the host's document", () => {
    it("shows a guest's change, and what is typed goes to the guest and to the disk", async () => {
        const { world, guest, document } = await open("one\ntwo\n");
        guest.files.write("a.txt", "one\ntwo\nthree\n");
        await until(() => document.getValue() === "one\ntwo\nthree\n");
        document.insert({ row: 0, column: 0 }, "zero ");
        await until(() => guest.files.read("a.txt") === "zero one\ntwo\nthree\n");
        await world.settle();
        expect(world.disk("a.txt")).toBe("zero one\ntwo\nthree\n");
    });

    it("what was typed before it was bound goes into the shared text", async () => {
        const { world, guest, document, kept } = await open("one\ntwo\n", "one\ntwo\ntyped");
        expect(document.getValue()).toBe("one\ntwo\ntyped");
        await until(() => guest.files.read("a.txt") === "one\ntwo\ntyped");
        await world.settle();
        expect([world.disk("a.txt"), kept]).toEqual(["one\ntwo\ntyped", []]);
    });

    it("a change by another program comes in as a small change, and undo does not take it back", async () => {
        const { world, document, file } = await open("one\ntwo\nthree\nfour\n");
        document.insert({ row: 0, column: 3 }, "!");
        await world.settle();
        file.set("one!\ntwo\nthree\nFOUR\n");
        await world.clock.pass(8_000);
        await until(() => document.getValue() === "one!\ntwo\nthree\nFOUR\n");
        document.getUndoManager().undo(document);
        expect(document.getValue()).toBe("one\ntwo\nthree\nFOUR\n");
        await world.settle();
        expect(world.disk("a.txt")).toBe("one\ntwo\nthree\nFOUR\n");
    });

    it("other line breaks from a guest stay as they are, in the document and on the disk", async () => {
        const { world, held, document } = await open("one\ntwo\n");
        const other = await world.join("other");
        await until(() => other.files.has("a.txt"));
        other.files.text("a.txt").insert(0, "x\r\ny\r\n");
        await until(() => document.getLength() === 5);
        document.insert({ row: 1, column: 1 }, "!");
        document.insert({ row: 4, column: 0 }, "end");
        await world.settle();
        expect(world.disk("a.txt")).toBe("x\r\ny!\r\none\ntwo\nend");
        expect(held.files.read("a.txt")).toBe(world.disk("a.txt"));
        expect(other.files.features.size).toBeGreaterThan(0);
    });

    it("a guest who takes the file out of the session changes neither the document nor the disk", async () => {
        const { world, guest, document, troubles } = await open("one\n");
        document.insert({ row: 0, column: 0 }, "typed ");
        await until(() => guest.files.read("a.txt").startsWith("typed"));
        (guest as unknown as { doc: import("yjs").Doc }).doc.getMap("files").delete("a.txt");
        await until(() => troubles.length > 0);
        expect(troubles).toMatchObject([{ kind: "removed" }]);
        expect(document.getValue()).toBe("typed one\n");
        await world.settle();
        expect(world.files()).toEqual(["a.txt"]);
        expect(["one\n", "typed one\n"]).toContain(world.disk("a.txt"));
    });

    it("opening it first brings in what the disk has got since", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "one" });
        await held.open("a.txt");
        await world.settle();
        (world.root.entries.get("a.txt") as FakeFile).set("two");
        // Before the next look at the disk
        await held.open("a.txt");
        expect(held.files.read("a.txt")).toBe("two");
    });

    it.each([1, 2, 3, 4, 5, 6])("nothing is lost while both type and another program writes: %i", async (seed) => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const below = numbers(seed);
        const random = () => below(1_000) / 1_000;
        const { world, held, guest, document, file, kept } = await open(Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join(""));
        const typed: string[] = [];
        // Each its own lines, so that nothing they do is a conflict
        for (let i = 0; i < 150; i++) {
            const who = Math.floor(random() * 10);
            const mark = `<${i}>`;
            if (who < 5) {
                typed.push(mark);
                document.insert({ row: Math.floor(random() * 9), column: 0 }, mark);
            } else if (who < 9) {
                typed.push(mark);
                const lines = guest.files.read("a.txt").split("\n");
                lines[11 + Math.floor(random() * 8)] += mark;
                guest.files.write("a.txt", lines.join("\n"));
            } else {
                typed.push(mark);
                const lines = file.text.split("\n");
                lines[22 + Math.floor(random() * 7)] += mark;
                file.set(lines.join("\n"));
            }
            await world.clock.pass(Math.floor(random() * 400));
            if (random() < 0.5) {
                await quiet();
            }
        }
        await world.clock.pass(10_000);
        await world.settle();
        await until(() => guest.files.read("a.txt") === held.files.read("a.txt"));
        const text = document.getValue();
        for (const mark of typed) {
            expect(text.split(mark), mark).toHaveLength(2);
        }
        expect([held.files.read("a.txt"), world.disk("a.txt")]).toEqual([text, text]);
        expect([kept, world.files()]).toEqual([[], ["a.txt"]]);
        vi.restoreAllMocks();
    });
});
