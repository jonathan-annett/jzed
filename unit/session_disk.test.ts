/** "On disk": only with a receipt, and only for the text that is here now. And the whole folder as the editor sees it */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiskWatch, type OnDisk } from "../app/js/fs/session_disk.ts";
import { SessionFs, type SessionTrouble } from "../app/js/fs/session_fs.ts";
import { describeStatus, SessionWatch, type Known } from "../app/js/fs/session_status.ts";
import { importKey } from "../app/js/session/crypto.ts";
import { OPEN_WITHIN } from "../app/js/session/folder.ts";
import { MemoryStorage, SessionClient } from "../app/js/session/index.ts";
import { FolderHolder, FOLDER_FEATURES, hashOf, type FolderHolderOptions } from "./support/folder_holder.ts";
import { RelayStandIn } from "./support/relay_room.ts";
import { Clock, quiet, testEnvironment, until } from "./support/session_env.ts";
import { SessionHolder } from "./support/session_holder.ts";

const RELAY = "https://relay.example";

async function open(holder: SessionHolder) {
    const clock = new Clock();
    const env = testEnvironment(holder.relay, clock);
    const storage = new MemoryStorage();
    await storage.keep({ id: holder.id, relay: RELAY, key: await importKey(env.crypto, holder.key), name: "project", device: "Mac", added: 1 });
    const session = await new SessionClient({ relays: [RELAY], storage, env }).open(holder.id);
    await until(() => session.state === "synced" && session.holderPresent);
    await quiet();
    const troubles: SessionTrouble[] = [];
    let state: string | undefined;
    const fs = new SessionFs(session, {
        state: { read: async () => state, write: async (json) => void (state = json) },
        report: (trouble) => troubles.push(trouble), notifyDelay: 0
    });
    return { session, clock, fs, troubles };
}

async function folder(files: Record<string, string | number>, options: FolderHolderOptions = {}, shared: string[] = []) {
    const holder = new FolderHolder(new RelayStandIn(), files, options);
    shared.forEach((path) => holder.put(path, String(files[path])));
    await quiet();
    return { holder, ...await open(holder) };
}

describe("the indicator", () => {
    const known = (disk: Partial<OnDisk> | undefined, change: Partial<Known> = {}): Known => ({
        state: "synced", holder: true, others: true, unsent: false, tooLarge: false, ended: null, ...change,
        disk: disk && { folder: "writable", file: "written", failed: [], ...disk }
    });
    const label = (disk: Partial<OnDisk> | undefined, change?: Partial<Known>) => describeStatus(known(disk, change)).label;

    it("has a label for each state of the disk", () => {
        expect(label(undefined)).toBe("Shared");
        expect(label({})).toBe("On disk");
        expect(label({ folder: null })).toBe("On disk");
        expect(label({ file: "unknown" })).toBe("Shared · not confirmed on disk");
        expect(label({ file: { state: "pending" } })).toBe("Shared · not on disk yet");
        expect(label({ file: null })).toBe("Shared");
        expect(label({ folder: "lapsed" })).toBe("Not on disk · no access");
        expect(label({ folder: "copy" })).toBe("Shared · not written to a disk");
        expect(label({ folder: "none" })).toBe("Shared · not written to a disk");
        expect(label({ failed: ["/b.txt"] })).toBe("On disk · 1 other file not on disk");
        const failed = describeStatus(known({ file: { state: "failed", code: "missing", message: "a.txt was <b>deleted</b>" }, failed: ["/b.txt", "/c.txt"] }));
        expect(failed).toMatchObject({ tone: "bad", label: "Not on disk" });
        for (const text of ["Another program has deleted the file there.", "“a.txt was <b>deleted</b>”", "/b.txt, /c.txt."]) {
            expect(failed.detail).toContain(text);
        }
    });

    it("claims it only while the holder is there and everything reaches it", () => {
        for (const change of [{ holder: false }, { state: "syncing" }, { state: "offline", holder: false, others: false }, { ended: "revoked" }, { tooLarge: true }] as const) {
            expect(label({}, change)).toBe(describeStatus({ ...known(undefined, change) }).label);
            expect(label({}, change)).not.toMatch(/disk/i);
        }
    });

    it("says that others cannot join a large session only if the holder has no split-sync", () => {
        expect(describeStatus(known(undefined, { tooLarge: true })).detail).toContain("no other device may be able to join");
        const { detail } = describeStatus(known(undefined, { tooLarge: true, joinable: true }));
        expect(detail).not.toContain("join");
        const listeners = new Map<string, (event: unknown) => void>();
        const files = { features: new Set<never>() };
        const session = { state: "synced", holderPresent: true, participants: [], files, on: (name: string, listener: () => void) => void listeners.set(name, listener) };
        const watch = new SessionWatch(session as never, () => {}, { now: () => 0, online: () => true });
        listeners.get("error")!({ code: "session-too-large" });
        expect(watch.status.label).toBe("Session too large");
        files.features = new Set(["split-sync"] as never[]);
        listeners.get("features")!(files.features);
        expect(watch.status.label).toBe("Shared");
    });
});

describe("the text that is on the disk", () => {
    afterEach(() => void vi.useRealTimers());
    /** Debounced by a clock moved by hand; the hashes are real */
    async function watched(options: FolderHolderOptions = {}) {
        const world = await folder({ "a.txt": "one\n", "b.txt": "two\n" }, options, ["a.txt", "b.txt"]);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const seen: unknown[] = [];
        const disk: DiskWatch = new DiskWatch(world.session, () => seen.push(disk.known?.file));
        disk.show("/a.txt");
        const file = () => disk.known?.file;
        const pause = async (ms = 300) => {
            await quiet();
            vi.advanceTimersByTime(ms);
            await quiet();
        };
        return { ...world, disk, file, pause, seen };
    }

    it("is confirmed by a receipt with its hash, and no longer after the next key, whoever types", async () => {
        const { holder, session, file, pause } = await watched();
        await pause();
        expect(file()).toBe("unknown");
        holder.save("a.txt");
        await pause();
        expect(file()).toBe("written");
        for (const type of [() => session.files.write("a.txt", "mine\n"), () => holder.files.get("a.txt")!.insert(0, "x")]) {
            type();
            await quiet();
            // Before the pause, and after it: the receipt is for another text
            expect(file()).toBe("unknown");
            await pause();
            expect(file()).toBe("unknown");
            holder.save("a.txt");
            await pause();
            expect(file()).toBe("written");
        }
        // Back to a text that was written, before anything new was
        session.files.write("a.txt", "xmine\ny");
        session.files.write("a.txt", "xmine\n");
        expect(file()).toBe("unknown");
        await pause(299);
        expect(file()).toBe("unknown");
        await pause(1);
        expect(file()).toBe("written");
    });

    it("a change while the hash is made is not covered by it", async () => {
        const { holder, session, file, seen } = await watched();
        holder.save("a.txt");
        await quiet();
        const { hash } = session.folder;
        session.folder.hash = async (path) => {
            const result = await hash.call(session.folder, path);
            session.folder.hash = hash;
            session.files.write("a.txt", "newer\n");
            return result;
        };
        vi.advanceTimersByTime(0);
        await quiet();
        expect(session.files.read("a.txt")).toBe("newer\n");
        expect(file()).toBe("unknown");
        expect(seen).not.toContain("written");
    });

    it("follows the file that is shown, and tells of the others that failed", async () => {
        const { holder, disk, file, pause } = await watched();
        holder.save("a.txt");
        holder.fail("b.txt", "error", "disk <full>");
        await pause();
        expect(disk.known).toEqual({ folder: "writable", file: "written", failed: ["/b.txt"] });
        disk.show("/b.txt");
        expect(disk.known).toEqual({ folder: "writable", file: { state: "failed", code: "error", message: "disk <full>" }, failed: [] });
        holder.pending("b.txt");
        await pause();
        expect(file()).toEqual({ state: "pending" });
        disk.show("zed::start");
        expect(file()).toBeNull();
        disk.show("/new.txt");
        expect(file()).toBeNull();
        disk.show("/a.txt");
        expect(file()).toBe("unknown");
        await pause();
        expect(file()).toBe("written");
    });

    it("a wrong hash, and a holder that no longer reports, confirm nothing", async () => {
        const { holder, file, pause } = await watched({ honours: false });
        holder.disk.set("a.txt", { state: "written", hash: hashOf("something else"), at: 1 });
        await pause();
        expect(file()).toBe("unknown");
    });

    it("is not spoken of without the feature", async () => {
        const { holder, disk, pause } = await watched({ features: FOLDER_FEATURES.filter((name) => name !== "disk-receipts") });
        holder.save("a.txt");
        await pause();
        expect(disk.known).toBeUndefined();
    });
});

describe("the project", () => {
    const FOLDER = { "a.txt": "one\n", "src/b.js": "two\n", "x.png": 10, "big.log": 2_000_000, ".git/config": "secret", ".env": "KEY=1", ".zedstate": "{}" };

    it("lists the whole folder, asks by itself, and hides what is closed", async () => {
        const { holder, fs } = await folder(FOLDER, {}, ["a.txt"]);
        const lists: string[][] = [];
        fs.watchFileList((files) => lists.push(files));
        await until(() => holder.meta.get("listFiles") === true);
        await vi.waitFor(async () => expect(lists.length).toBeGreaterThan(0));
        const listed = await fs.listFiles();
        expect(listed.filter((path) => !/env/.test(path))).toEqual(["/a.txt", "/big.log", "/src/b.js", "/x.png"]);
        expect(listed).not.toContain("/.git/config");
        expect(lists.at(-1)).toEqual(listed);
        expect(["/a.txt", "/src/b.js", "/x.png", "/big.log", "/nothing", "/.zedstate"].map((path) => fs.listedOnly(path)))
            .toEqual([null, { note: null }, { note: "not text" }, { note: "too large" }, null, null]);
    });

    it("a hostile list opens nothing that is closed", async () => {
        const { holder, fs, session } = await folder({}, { honours: false });
        holder.list.set("0", [[".git/config", 1, "text"], ["a/.GIT/hooks/x", 1, "text"], ["../up", 1, "text"]]);
        holder.meta.set("listInfo", { count: 3, cut: false });
        await until(() => session.folder.list() !== null);
        expect(await fs.listFiles()).toEqual([]);
        expect(fs.listedOnly("/.git/config")).toBeNull();
        await expect(fs.fetchFile("/.git/config")).rejects.toMatchObject({ code: "unsupported" });
        await expect(fs.fetchFile("/../up")).rejects.toMatchObject({ code: "io" });
        expect(holder.requests.size).toBe(0);
    });

    it("only opening asks for a text; reading, searching and unknown paths do not", async () => {
        const { holder, fs } = await folder(FOLDER, {}, ["a.txt"]);
        await until(() => fs.listedOnly("/src/b.js") !== null);
        await expect(fs.readFile("/src/b.js")).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining("not in the session yet") });
        await expect(fs.readFile("/src/b.js", true)).rejects.toMatchObject({ code: "unsupported" });
        await expect(fs.getCacheTag("/src/b.js")).rejects.toMatchObject({ code: "unsupported" });
        await expect(fs.fetchFile("/new.txt")).rejects.toBe(404);
        await expect(fs.fetchFile("/A.txt")).rejects.toBe(404);
        expect(fs.unsearched()).toMatch(/^Only the files whose text is in the session are searched\. \d more of this folder (is|are) not/);
        expect(holder.asked).toEqual([]);
        expect(await fs.fetchFile("/src/b.js")).toBe("two\n");
        expect(await fs.fetchFile("/a.txt")).toBe("one\n");
        expect(holder.asked).toEqual(["src/b.js"]);
        expect(fs.listedOnly("/src/b.js")).toBeNull();
        expect(await fs.readFile("/src/b.js")).toBe("two\n");
    });

    it("has a message of its own for each refusal, the time limit and an absent holder", async () => {
        const { holder, fs, clock, session } = await folder({ "a.txt": "one" });
        await until(() => fs.listedOnly("/a.txt") !== null);
        holder.slow = true;
        const messages = new Set<string>();
        const hear = async (opening: Promise<string>) => {
            const error = await opening.then(() => null, (error: Error) => error);
            expect(error).toMatchObject({ name: "FsError", path: "/a.txt" });
            messages.add(error!.message);
        };
        const reasons = ["bad-request", "bad-path", "skipped", "not-found", "not-text", "too-large", "no-permission", "busy", "limit", "failed"];
        for (const reason of reasons) {
            const opening = hear(fs.fetchFile("/a.txt"));
            await until(() => holder.requests.size === 1);
            holder.settle([...holder.requests.keys()][0]!, { ok: false, reason });
            await opening;
        }
        const silent = hear(fs.fetchFile("/a.txt"));
        await until(() => holder.requests.size === 1);
        await clock.pass(OPEN_WITHIN);
        await silent;
        holder.line.socket.close();
        await until(() => !session.holderPresent);
        await hear(fs.fetchFile("/a.txt"));
        expect(messages.size).toBe(reasons.length + 2);
    });

    it("a new file is written as ever, also under a name that only the list has", async () => {
        const { holder, fs } = await folder({ "a.txt": "one" });
        await until(() => fs.listedOnly("/a.txt") !== null);
        await fs.writeChecked("/new.txt", "mine", undefined);
        await fs.writeChecked("/a.txt", "mine too", undefined);
        await until(() => holder.text("a.txt") === "mine too" && holder.text("new.txt") === "mine");
    });

    it("says once that the list is cut, and takes back what a newer holder makes untrue", async () => {
        const { holder, fs, session, troubles } = await folder({ "a": "", "b": "", "c": "" }, { mostListed: 2, features: ["file-list"] });
        await vi.waitFor(() => expect(troubles).toEqual([{ kind: "list-cut", count: 2 }]));
        holder.folder["d"] = "";
        holder.publish();
        holder.put("big.txt", "x".repeat(1_000_001));
        await vi.waitFor(async () => expect(await fs.listFiles()).toContain("/big.txt"));
        expect(troubles.slice(1)).toEqual([{ kind: "too-large", path: "/big.txt" }]);
        holder.meta.set("features", FOLDER_FEATURES);
        await until(() => session.files.features.has("save-over-1mb"));
        expect(troubles.slice(2)).toEqual([{ kind: "fits", path: "/big.txt" }]);
    });

    it("without the features is what it was: shared files only, and nothing is asked", async () => {
        const holder = new SessionHolder(new RelayStandIn());
        holder.put("a.txt", "one");
        await quiet();
        const { fs } = await open(holder);
        expect(await fs.listFiles()).toEqual(["/a.txt"]);
        await expect(fs.fetchFile("/b.txt")).rejects.toBe(404);
        expect(fs.unsearched()).toBeNull();
        await quiet();
        expect(holder.meta.toJSON()).toEqual({ phoneSeen: true });
        for (const name of ["requests", "answers", "list", "disk"]) {
            expect(holder.doc.getMap(name).size).toBe(0);
        }
    });
});
