/** A jzed that holds a session: files, writing back, receipts. Joiners are the joining library, unchanged */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { SessionHost } from "../app/js/session/host.ts";
import { SessionError } from "../app/js/session/index.ts";
import { docOf, HostWorld } from "./support/host_world.ts";
import { hashOf } from "./support/folder_holder.ts";
import { quiet, until, untilClock } from "./support/session_env.ts";

const BOM = "\ufeff";

/** A world with one shared file and one joiner */
async function shared(text: string, path = "a.txt") {
    const world = new HostWorld();
    await world.hold({ [path]: text });
    await world.held.open(path);
    const joiner = await world.join();
    await until(() => joiner.files.has(path));
    await world.settle();
    return { world, held: world.held, joiner, file: world.root.entries.get(path) as import("./fake_fs.ts").FakeFile };
}

describe("editing", () => {
    it.each([["LF", "one\ntwo\nthree\n"], ["CRLF", "one\r\ntwo\r\nthree\r\n"], ["emoji", "one 😀\n👩‍👩‍👧 two\n"]])("%s: both ways, and on the disk", async (_name, text) => {
        const { world, held, joiner } = await shared(text);
        const other = await world.join("second");
        joiner.files.write("a.txt", text.replace("two", "TWO 🚀"));
        await until(() => held.files.read("a.txt").includes("TWO"));
        held.files.write("a.txt", held.files.read("a.txt").replace("one", "ONE"));
        await until(() => [joiner, other].every((session) => session.files.read("a.txt").includes("ONE")));
        await world.settle();
        const wanted = text.replace("two", "TWO 🚀").replace("one", "ONE");
        expect([held, joiner, other].map((session) => session.files.read("a.txt"))).toEqual([wanted, wanted, wanted]);
        expect(world.disk("a.txt")).toBe(wanted);
        expect(world.files()).toEqual(["a.txt"]);
    });

    it("ends equal although frames are lost and repeated", async () => {
        const { world, held, joiner } = await shared("start\n");
        let count = 0;
        world.relay.options.deliver = (frame) => [[], [frame], [frame, frame]][count++ % 3]!;
        for (let i = 0; i < 12; i++) {
            const from = i % 2 ? held : joiner;
            from.files.write("a.txt", from.files.read("a.txt") + `${i}\n`);
            await quiet();
        }
        world.relay.options.deliver = undefined;
        await world.clock.pass(130_000);
        await until(() => held.files.read("a.txt") === joiner.files.read("a.txt"));
        await world.settle();
        const text = held.files.read("a.txt");
        expect(text.split("\n").filter(Boolean).sort()).toEqual(["start", ...Array.from({ length: 12 }, (_, i) => String(i))].sort());
        expect(world.disk("a.txt")).toBe(text);
    });

    it("while somebody types without a pause, the disk is not more than five seconds behind", async () => {
        const { world, joiner } = await shared("");
        for (let i = 0; i < 60; i++) {
            joiner.files.write("a.txt", joiner.files.read("a.txt") + "x");
            await world.clock.pass(100);
        }
        await until(() => world.disk("a.txt") !== "");
        await world.settle();
        expect(world.disk("a.txt")).toBe("x".repeat(60));
    });
});

describe("the holder goes away", () => {
    it("the others go on, see that it is not on the disk, and it is written when the holder is back", async () => {
        const { world, held, joiner } = await shared("one\n");
        const other = await world.join("second");
        const onDisk = async (text: string) => {
            const receipt = joiner.folder.receipt("a.txt");
            return receipt?.state === "written" && receipt.hash === hashOf(text) && receipt.hash === await joiner.folder.hash("a.txt");
        };
        expect(await onDisk("one\n")).toBe(true);
        expect(await held.stop()).toBe("stopped");
        await until(() => !joiner.holderPresent);
        joiner.files.write("a.txt", "one\ntwo\n");
        joiner.files.create("new.txt", "fresh");
        await until(() => other.files.has("new.txt"));
        expect(await onDisk("one\ntwo\n")).toBe(false);
        expect(world.disk("a.txt")).toBe("one\n");
        await world.hold();
        await until(() => world.held.files.has("new.txt"));
        await world.settle();
        expect([world.disk("a.txt"), world.disk("new.txt")]).toEqual(["one\ntwo\n", "fresh"]);
        await until(() => joiner.folder.receipt("new.txt")?.state === "written");
        expect(await onDisk("one\ntwo\n")).toBe(true);
    });

    it("changes on the disk and in the session meanwhile are merged when it returns", async () => {
        const { world, held, joiner, file } = await shared("one\ntwo\nthree\nfour\nfive\n");
        await held.stop();
        joiner.files.write("a.txt", "ONE\ntwo\nthree\nfour\nfive\n");
        file.set("one\ntwo\nthree\nfour\nFIVE\n");
        await world.hold();
        await until(() => world.held.files.read("a.txt").startsWith("ONE"));
        await world.settle();
        expect(world.disk("a.txt")).toBe("ONE\ntwo\nthree\nfour\nFIVE\n");
        await until(() => joiner.files.read("a.txt") === world.disk("a.txt"));
        expect(world.files()).toEqual(["a.txt"]);
    });

    it("a document that could not be stored does not come back over a newer file", async () => {
        const { world, held, joiner } = await shared("one\n");
        // If a device still has the change, it would come from there a second time
        await joiner.leave();
        world.storage.append = async () => { throw new Error("full"); };
        world.storage.compact = async () => { throw new Error("full"); };
        held.files.write("a.txt", "two, on the disk only\n");
        await world.settle();
        await held.stop();
        expect(world.disk("a.txt")).toBe("two, on the disk only\n");
        await world.hold();
        await world.settle();
        await world.settle();
        expect(world.disk("a.txt")).toBe("two, on the disk only\n");
        expect(world.held.files.read("a.txt")).toBe("two, on the disk only\n");
    });

    it("stopping writes and tells what was changed a moment before", async () => {
        const { world, held, joiner } = await shared("one\n");
        joiner.files.write("a.txt", "last words\n");
        await until(() => held.files.read("a.txt") === "last words\n");
        await held.stop();
        expect(world.disk("a.txt")).toBe("last words\n");
        await until(() => (joiner.folder.receipt("a.txt") as { hash?: string }).hash === hashOf("last words\n"));
        expect(world.locks.names).toEqual([]);
    });
});

describe("what may be written over", () => {
    it("never a file that was not read: it wins the name, and the joiner's text gets another", async () => {
        const world = new HostWorld();
        await world.hold({ "notes.txt": "mine, unread\n" });
        const joiner = await world.join();
        joiner.files.create("notes.txt", "theirs\n");
        await until(() => world.held.files.has("notes.txt"));
        await world.settle();
        await world.settle();
        expect(world.disk("notes.txt")).toBe("mine, unread\n");
        expect(world.disk("notes (guest).txt")).toBe("theirs\n");
        await until(() => joiner.files.has("notes (guest).txt"));
        expect(joiner.files.read("notes.txt")).toBe("mine, unread\n");
        expect(world.notices()).toEqual([{ kind: "name-taken", path: "notes.txt", copy: "notes (guest).txt" }]);
    });

    it("an empty new entry fills with the file that is there", async () => {
        const world = new HostWorld();
        await world.hold({ "notes.txt": "mine\n" });
        const joiner = await world.join();
        joiner.files.create("notes.txt");
        await until(() => world.held.files.has("notes.txt"));
        await world.settle();
        await until(() => joiner.files.read("notes.txt") !== "");
        expect(joiner.files.read("notes.txt")).toBe("mine\n");
        expect(world.files()).toEqual(["notes.txt"]);
    });

    it("nor a binary or large one", async () => {
        const world = new HostWorld();
        await world.hold({ "data": "a\0b", "large.txt": "x".repeat(1_000_001) });
        const joiner = await world.join();
        joiner.files.create("data", "theirs");
        joiner.files.create("large.txt", "theirs");
        await until(() => world.held.files.has("large.txt"));
        await world.settle();
        expect(world.disk("data")).toBe("a\0b");
        expect(world.disk("large.txt")).toHaveLength(1_000_001);
        expect([...world.held.unsaved()].map(([path, { code }]) => [path, code])).toEqual([["data", "not-text"], ["large.txt", "too-large"]]);
        await until(() => joiner.folder.failures().length === 2);
        // Looking again changes nothing
        await world.clock.pass(20_000);
        expect(world.files()).toEqual(["data", "large.txt"]);
    });

    it("an entry that a joiner sets anew counts as unread again: nobody's text is lost", async () => {
        const { world, joiner } = await shared("on the disk\n");
        const doc = docOf(joiner);
        doc.transact(() => doc.getMap("files").set("a.txt", new Y.Text("another\n")));
        await until(() => world.held.files.read("a.txt") === "another\n");
        await world.settle();
        await world.settle();
        expect(world.disk("a.txt")).toBe("on the disk\n");
        expect(world.disk("a (guest).txt")).toBe("another\n");
    });

    it("a change by another program is merged when it is elsewhere", async () => {
        const { world, joiner, file } = await shared("one\ntwo\nthree\nfour\nfive\n");
        file.set("one\ntwo\nthree\nfour\nFIVE\n");
        joiner.files.write("a.txt", "ONE\ntwo\nthree\nfour\nfive\n");
        await until(() => world.held.files.read("a.txt").startsWith("ONE"));
        await world.settle();
        expect(world.disk("a.txt")).toBe("ONE\ntwo\nthree\nfour\nFIVE\n");
        await until(() => joiner.files.read("a.txt").includes("FIVE"));
        expect(world.files()).toEqual(["a.txt"]);
    });

    it("a change by another program reaches the others although nobody types", async () => {
        const { world, joiner, file } = await shared("one\n");
        file.set("one\nfrom outside\n");
        await world.clock.pass(8_000);
        await until(() => joiner.files.read("a.txt") === "one\nfrom outside\n");
        expect(world.disk("a.txt")).toBe("one\nfrom outside\n");
    });

    it("at the same place, the disk's text is kept as .bak before it is written over", async () => {
        const { world, joiner, file } = await shared("one\ntwo\n");
        file.set("one\nfrom outside\n");
        joiner.files.write("a.txt", "one\nfrom the joiner\n");
        await until(() => world.held.files.read("a.txt").includes("joiner"));
        await world.settle();
        expect(world.disk("a.txt")).toBe("one\nfrom the joiner\n");
        expect(world.disk("a.txt.bak")).toBe("one\nfrom outside\n");
        expect(world.notices()).toEqual([{ kind: "conflict", path: "a.txt", copy: "a.txt.bak" }]);
        // The next copy does not take its place, nor that of a file in the session
        world.held.files.create("a.txt.bak3", "");
        joiner.files.create("a.txt.bak2", "somebody's");
        await until(() => world.held.files.has("a.txt.bak2"));
        await world.settle();
        world.root.entries.delete("a.txt.bak2");
        file.set("one\nagain\n");
        joiner.files.write("a.txt", "one\nthe joiner again\n");
        await until(() => world.held.files.read("a.txt").includes("again"));
        await world.settle();
        expect([world.disk("a.txt.bak"), world.disk("a.txt.bak2"), world.disk("a.txt.bak4")]).toEqual(["one\nfrom outside\n", null, "one\nagain\n"]);
    });

    it("without room for the copy, nothing is written over", async () => {
        const { world, joiner, file } = await shared("one\ntwo\n");
        file.set("one\nfrom outside\n");
        const blocked = await world.root.put("a.txt.bak", "");
        blocked.failRead = "NotReadableError";
        joiner.files.write("a.txt", "one\nfrom the joiner\n");
        await until(() => world.held.files.read("a.txt").includes("joiner"));
        await world.settle();
        expect(world.disk("a.txt")).toBe("one\nfrom outside\n");
        expect(world.held.unsaved().get("a.txt")?.code).toBe("error");
        blocked.failRead = null;
        world.root.entries.delete("a.txt.bak");
        await world.clock.pass(12_000);
        await until(() => world.held.saved);
        expect([world.disk("a.txt"), world.disk("a.txt.bak")]).toEqual(["one\nfrom the joiner\n", "one\nfrom outside\n"]);
    });

    it("a change in the very moment of writing is not written over", async () => {
        const { world, joiner, file } = await shared("one\ntwo\nthree\n");
        file.onWritten = () => {
            file.onWritten = null;
            file.set("one\ntwo\nTHREE\n");
        };
        joiner.files.write("a.txt", "ONE\ntwo\nthree\n");
        await until(() => world.held.files.read("a.txt").startsWith("ONE"));
        await world.settle();
        expect(world.disk("a.txt")).toBe("ONE\ntwo\nTHREE\n");
    });

    it("an entry that is set anew in the very moment of writing is not taken for a change of the old one", async () => {
        const { world, held, joiner, file } = await shared("one\n");
        file.onWritten = () => {
            file.onWritten = null;
            docOf(held).transact(() => docOf(held).getMap("files").set("a.txt", new Y.Text("another\n")));
        };
        joiner.files.write("a.txt", "two\n");
        await until(() => held.files.read("a.txt") === "two\n");
        await world.settle();
        await world.settle();
        expect([world.disk("a.txt"), world.disk("a (guest).txt")]).toEqual(["two\n", "another\n"]);
    });

    it("a byte order mark and the line breaks stay", async () => {
        const { world, joiner } = await shared(BOM + "one\r\ntwo\r\n");
        expect(joiner.files.read("a.txt")).toBe("one\r\ntwo\r\n");
        joiner.files.write("a.txt", "one\nTWO\n");
        await until(() => world.held.files.read("a.txt").includes("TWO"));
        await world.settle();
        expect(world.disk("a.txt")).toBe(BOM + "one\r\nTWO\r\n");
        // One that a device puts into the text is taken out, not doubled
        const doc = docOf(joiner);
        doc.transact(() => joiner.files.text("a.txt").insert(0, BOM));
        await until(() => world.held.files.read("a.txt").startsWith(BOM));
        await world.settle();
        expect(world.disk("a.txt")).toBe(BOM + "one\r\nTWO\r\n");
        await until(() => joiner.files.read("a.txt") === "one\r\nTWO\r\n");
    });

    it("a file that grows past the limit for opening is still saved, and past that for saving it is said", async () => {
        const { world, joiner } = await shared("small\n");
        const large = "x".repeat(1_500_000) + "\n";
        joiner.files.write("a.txt", large);
        await until(() => world.held.files.read("a.txt") === large);
        await world.settle();
        expect(world.disk("a.txt")).toBe(large);
        // Also when the file on the disk is over the limit for opening
        joiner.files.write("a.txt", large + "more\n");
        await until(() => world.held.files.read("a.txt").endsWith("more\n"));
        await world.settle();
        expect(world.disk("a.txt")).toBe(large + "more\n");
        const doc = docOf(world.held);
        doc.transact(() => world.held.files.text("a.txt").insert(0, "y".repeat(50_000_000)));
        await world.settle();
        expect(world.disk("a.txt")).toBe(large + "more\n");
        expect(world.held.unsaved().get("a.txt")?.code).toBe("too-large");
    }, 30_000);

    it("a removed entry leaves the file, and a removed file is not made again", async () => {
        const { world, joiner, file } = await shared("one\n");
        const doc = docOf(joiner);
        doc.transact(() => doc.getMap("files").delete("a.txt"));
        await until(() => !world.held.files.has("a.txt"));
        await world.settle();
        expect(world.disk("a.txt")).toBe("one\n");
        await world.held.open("a.txt");
        await until(() => joiner.files.has("a.txt"));
        world.root.entries.delete("a.txt");
        await world.clock.pass(8_000);
        await until(() => joiner.folder.failures().length === 1);
        joiner.files.write("a.txt", "two\n");
        await until(() => world.held.files.read("a.txt") === "two\n");
        await world.settle();
        expect(world.files()).toEqual([]);
        expect(world.held.unsaved().get("a.txt")?.code).toBe("missing");
        world.held.restore("a.txt");
        await world.settle();
        expect(world.disk("a.txt")).toBe("two\n");
        expect(file.text).toBe("one\n");
    });
});

describe("the folder", () => {
    it("receipts have the hash of what is on the disk, and say when it is late", async () => {
        const { world, held, joiner, file } = await shared("one\n");
        file.failWrite = "NotReadableError";
        joiner.files.write("a.txt", "two\n");
        await until(() => held.files.read("a.txt") === "two\n");
        await world.settle();
        await until(() => joiner.folder.receipt("a.txt")?.state === "failed");
        expect(JSON.stringify(docOf(held).getMap("disk").toJSON())).not.toContain("NotReadable");
        file.failWrite = null;
        await world.clock.pass(12_000);
        await until(() => joiner.folder.receipt("a.txt")?.state === "written");
        expect(joiner.folder.receipt("a.txt")).toEqual({ state: "written", hash: hashOf("two\n") });
        expect(world.disk("a.txt")).toBe("two\n");
    });

    it("a hash that comes late does not hide that something failed since", async () => {
        const { world, held, joiner, file } = await shared("one\n");
        const { env } = (held as unknown as { context: { env: { crypto: Crypto } } }).context;
        const real = env.crypto;
        let release!: () => void;
        const blocked = new Promise<void>((resolve) => release = resolve);
        env.crypto = {
            getRandomValues: real.getRandomValues.bind(real),
            subtle: new Proxy(real.subtle, { get: (subtle, name: "digest") => name === "digest" ?
                (...args: Parameters<SubtleCrypto["digest"]>) => blocked.then(() => subtle.digest(...args)) : (subtle[name] as () => unknown).bind(subtle) })
        } as Crypto;
        held.files.write("a.txt", "two\n");
        await world.settle();
        file.failWrite = "NotReadableError";
        held.files.write("a.txt", "three\n");
        await world.settle();
        await until(() => joiner.folder.receipt("a.txt")?.state === "failed");
        release();
        await quiet();
        await world.clock.pass(1_000);
        expect(joiner.folder.receipt("a.txt")?.state).toBe("failed");
    });

    it("withdrawn permission is said, nothing is lost, and it is written when it is back", async () => {
        const { world, held, joiner, file } = await shared("one\n");
        await world.root.put("b.txt", "b");
        await held.open("b.txt");
        expect(joiner.folder.diskState()).toBe("writable");
        file.failWrite = "NotAllowedError";
        joiner.files.write("a.txt", "two\n");
        await until(() => held.files.read("a.txt") === "two\n");
        await world.settle();
        expect(held.diskState).toBe("lapsed");
        await until(() => joiner.folder.diskState() === "lapsed" && joiner.folder.receipt("a.txt")?.state === "failed");
        // It can still be read, which does not make it writable
        await world.clock.pass(3_500);
        expect(held.diskState).toBe("lapsed");
        file.failWrite = null;
        await world.clock.pass(12_000);
        await until(() => joiner.folder.diskState() === "writable" && joiner.folder.receipt("a.txt")?.state === "written");
        expect(world.disk("a.txt")).toBe("two\n");
    });

    it("the list, opening by request, and all files", async () => {
        const world = new HostWorld();
        await world.hold({ "a.txt": "a", "src/b.js": "bb", "pic.png": "x", "nul": "a\0", "big.txt": "x".repeat(1_000_001), ".git/config": "secret", ".ssh/id": "secret", "node_modules/x/i.js": "x" });
        const joiner = await world.join();
        expect([...joiner.files.features].sort()).toEqual(["disk-receipts", "disk-watch", "file-list", "open-request", "save-over-1mb", "split-sync"]);
        expect(docOf(joiner).getMap("list").size).toBe(0);
        joiner.folder.requestList();
        await quiet();
        await world.clock.pass(2_000);
        await untilClock(world.clock, () => joiner.folder.list() !== null);
        expect(joiner.folder.list()).toEqual({
            cut: false, refused: 0, files: [
                { path: "a.txt", size: 1, kind: "text" }, { path: "big.txt", size: 1_000_001, kind: "large" }, { path: "nul", size: 2, kind: "text" },
                { path: "pic.png", size: 1, kind: "binary" }, { path: "src/b.js", size: 2, kind: "text" }
            ]
        });
        const outcomes = await Promise.all(["src/b.js", "big.txt", "nul", "pic.png"].map((path) => joiner.folder.open(path)));
        expect(outcomes).toEqual(["opened", "too-large", "not-text", "not-text"]);
        expect(joiner.files.read("src/b.js")).toBe("bb");
        // A file made by another program is found while somebody is there
        await world.root.put("later.txt", "later");
        await world.clock.pass(35_000);
        await until(() => joiner.folder.listed("later.txt") !== null);
        joiner.files.requestAllFiles();
        await until(() => joiner.files.has("later.txt"));
        await world.settle();
        expect(joiner.files.files().map(({ path }) => path)).toEqual(["a.txt", "later.txt", "src/b.js"]);
    });

    it("opening by the user of the holder: the reasons", async () => {
        const world = new HostWorld();
        const held = await world.hold({ "a.txt": "a", ".git/config": "x" });
        const code = (path: string) => held.open(path).then(() => "opened", (error: SessionError) => error.code + " " + error.message.split(": ")[1]);
        expect(await code("a.txt")).toBe("opened");
        expect(await code("A.txt")).toBe("not-shared not-found");
        expect(await code(".git/config")).toBe("not-shared skipped");
        expect(await code("../a.txt")).toBe("not-shared bad-path");
        await held.stop();
        expect(await code("a.txt")).toBe("not-shared failed");
    });

    it("a session of 20 MB opens on a new device", async () => {
        const world = new HostWorld();
        const text = (i: number) => `${i}\n` + "0123456789abcde\n".repeat(62_000);
        await world.hold(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}.txt`, text(i)])));
        await Promise.all(Array.from({ length: 21 }, (_, i) => world.held.open(`f${i}.txt`)));
        const joiner = await world.join();
        expect(joiner.files.files()).toHaveLength(21);
        expect(joiner.files.files().reduce((sum, { bytes }) => sum + bytes, 0)).toBeGreaterThan(20_000_000);
        expect(joiner.files.read("f20.txt")).toBe(text(20));
    }, 60_000);
});

describe("sessions that are not being held", () => {
    it("tell which texts were never written, which are lost if the session is forgotten", async () => {
        const { world, held, joiner } = await shared("one\n");
        const { host } = held as unknown as { host: SessionHost };
        const { id } = (await host.sessions())[0]!;
        await held.stop();
        expect(await host.unwritten(id)).toEqual([]);
        // As when the browser ended before they were written
        joiner.files.create("new.txt", "theirs", { offline: true });
        joiner.files.write("a.txt", "one\nmore\n");
        await world.storage.append(id, Y.encodeStateAsUpdate(docOf(joiner)));
        expect(await host.unwritten(id)).toEqual(["a.txt", "new.txt"]);
    });

    it("without the relay nothing is forgotten, unless it is to be forgotten here only", async () => {
        const { world, held } = await shared("one\n");
        const { host } = held as unknown as { host: SessionHost };
        const { id } = (await host.sessions())[0]!;
        await held.stop();
        vi.spyOn(world.relay, "accept").mockImplementation((socket) => socket.finish(1006, ""));
        const forgetting = host.forget(id);
        for (let i = 0; i < 20; i++) {
            await world.clock.pass(5_000);
            await quiet();
        }
        expect(await forgetting).toBe(false);
        expect(await host.sessions()).toHaveLength(1);
        expect(await host.forget(id, { onlyHere: true })).toBe(true);
        expect(await host.sessions()).toEqual([]);
        expect(world.relay.look(id).revoked).toBeFalsy();
    });

    it("the text that is on the disk is known also after the end", async () => {
        const { world, held, joiner } = await shared("one\n");
        joiner.files.write("a.txt", "two\n");
        await until(() => held.files.read("a.txt") === "two\n");
        await held.stop();
        expect(held.baseOf("a.txt")).toBe("two\n");
        expect(world.disk("a.txt")).toBe("two\n");
        expect(held.baseOf("other")).toBeUndefined();
    });
});
