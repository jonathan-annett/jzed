/** The `aceedit:` backend over a session of the library, with a holder and a second client over the relay stand-in */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { recoveryStore } from "../app/js/fs/recovery.ts";
import { SessionFs, type SessionFsEnvironment, type SessionTrouble } from "../app/js/fs/session_fs.ts";
import { importKey } from "../app/js/session/crypto.ts";
import { LOCAL_PERSON, MemoryStorage, SessionClient, type SessionOptions } from "../app/js/session/index.ts";
import type { FsPath } from "../app/types/fs.ts";
import { RelayStandIn, type StandInSocket } from "./support/relay_room.ts";
import { Clock, quiet, testEnvironment, until } from "./support/session_env.ts";
import { SessionHolder } from "./support/session_holder.ts";

const RELAY = "https://relay.example";

/** A holder with these files */
async function hold(files: Record<string, string> = {}) {
    const relay = new RelayStandIn();
    const holder = new SessionHolder(relay);
    for (const [path, text] of Object.entries(files)) {
        holder.put(path, text);
    }
    await quiet();
    return holder;
}

async function join(holder: SessionHolder, environment: Partial<SessionFsEnvironment> = {}, options: SessionOptions = {}) {
    const { relay } = holder;
    const sockets: StandInSocket[] = [];
    const clock = new Clock();
    const env = testEnvironment(relay, clock, {
        WebSocket: class extends relay.WebSocket {
            constructor(address: string) {
                super(address);
                sockets.push(this);
            }
        } as never
    });
    const storage = new MemoryStorage();
    await storage.keep({ id: holder.id, relay: RELAY, key: await importKey(env.crypto, holder.key), name: "project", device: "Mac", added: 1 });
    const client = new SessionClient({ relays: [RELAY], storage, env });
    const session = await client.open(holder.id, options);
    await until(() => session.state === "synced");
    await quiet();
    let state: string | undefined;
    const troubles: SessionTrouble[] = [];
    const fs = new SessionFs(session, {
        state: { read: async () => state, write: async (json) => void (state = json) },
        report: (trouble) => troubles.push(trouble),
        notifyDelay: 0,
        ...environment
    });
    const cut = () => relay.cut(sockets.at(-1)!);
    return { fs, session, client, storage, troubles, cut, clock };
}

async function setup(files: Record<string, string> = {}, environment: Partial<SessionFsEnvironment> = {}, options: SessionOptions = {}) {
    const holder = await hold(files);
    return { holder, ...await join(holder, environment, options) };
}

/** For what is passed on after a moment */
const settle = async () => {
    await quiet();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await quiet();
};
const conflict = expect.objectContaining({ code: "conflict" });

describe("reading", () => {
    it("lists and reads the files of the session, with a slash in front", async () => {
        const { fs } = await setup({ "b/c.txt": "two\r\n", "a.txt": "one\n" });
        expect(await fs.listFiles()).toEqual(["/a.txt", "/b/c.txt"]);
        expect(await fs.readFile("/a.txt")).toBe("one\n");
        expect(await fs.readFile("/b/c.txt")).toBe("two\r\n");
        expect(fs.getCapabilities()).toEqual({});
    });

    it("says 404 only when another device has answered and the file is not there", async () => {
        const { fs, cut, session } = await setup({ "a.txt": "one" });
        await expect(fs.readFile("/nothing")).rejects.toBe(404);
        await expect(fs.getCacheTag("/nothing")).rejects.toBe(404);
        cut();
        await until(() => session.state === "offline");
        await expect(fs.readFile("/nothing")).rejects.toMatchObject({ code: "disconnected" });
        await expect(fs.getCacheTag("/nothing")).rejects.toMatchObject({ code: "disconnected" });
        // What is here can be read and changed all the same
        expect(await fs.readFile("/a.txt")).toBe("one");
        await fs.writeChecked("/a.txt", "two", "one");
        expect(await fs.readFile("/a.txt")).toBe("two");
    });

    it("refuses paths that are none, and entries that are no texts, without saying 404", async () => {
        const { fs, holder, troubles } = await setup({ "a.txt": "one" });
        for (const path of ["/../x", "/a/../a.txt", "/a//b", "/a/", "/", "a.txt", "/a\\b"]) {
            await expect(fs.readFile(path), path).rejects.toMatchObject({ code: "io" });
            await expect(fs.writeChecked(path, "x", undefined), path).rejects.toMatchObject({ code: "io" });
        }
        (holder.files as Y.Map<unknown>).set("map", new Y.Map());
        await settle();
        await expect(fs.readFile("/map")).rejects.toMatchObject({ code: "unsupported" });
        await expect(fs.writeChecked("/map", "x", undefined)).rejects.toMatchObject({ code: "unsupported" });
        expect(await fs.listFiles()).toEqual(["/a.txt"]);
        expect(troubles).toEqual([{ kind: "refused", count: 1 }]);
    });

    it("does not list, read or write version control data and credentials", async () => {
        const { fs, holder } = await setup({ ".git/config": "[core]", "sub/.GIT/hooks/x": "#!", ".ssh/id": "x", ".gitignore": "x", ".zedstate": "theirs" });
        expect(await fs.listFiles()).toEqual(["/.gitignore"]);
        for (const path of ["/.git/config", "/sub/.GIT/hooks/x", "/.ssh/id", "/.git/new"]) {
            await expect(fs.readFile(path), path).rejects.toMatchObject({ code: "unsupported" });
            await expect(fs.writeChecked(path, "y", "[core]"), path).rejects.toMatchObject({ code: "unsupported" });
            await expect(fs.writeFile(path, "y"), path).rejects.toMatchObject({ code: "unsupported" });
        }
        await settle();
        expect(holder.text(".git/config")).toBe("[core]");
        expect(holder.files.has(".git/new")).toBe(false);
    });

    it("keeps /.zedstate here and never in the session", async () => {
        const { fs, holder } = await setup({ ".zedstate": "theirs" });
        await expect(fs.readFile("/.zedstate")).rejects.toBe(404);
        await fs.writeFile("/.zedstate", "{}");
        expect(await fs.readFile("/.zedstate")).toBe("{}");
        await fs.writeChecked("/.zedstate", "{1}", undefined);
        expect(await fs.readFile("/.zedstate")).toBe("{1}");
        await settle();
        expect(holder.text(".zedstate")).toBe("theirs");
        expect(holder.log.filter((entry) => entry === "update").length).toBeLessThanOrEqual(1);
    });
});

describe("writing", () => {
    it("a checked write needs the expected text, or no file", async () => {
        const { fs, holder } = await setup({ "a": "base" });
        await expect(fs.writeChecked("/a", "mine", "something else")).rejects.toEqual(conflict);
        await expect(fs.writeChecked("/a", "mine", undefined)).rejects.toEqual(conflict);
        await settle();
        expect(holder.text("a")).toBe("base");
        expect(await fs.writeChecked("/a", "mine", "base")).toBeUndefined();
        await fs.writeChecked("/new/b", "new", undefined);
        // Already so: nothing to refuse
        await fs.writeChecked("/a", "mine", "something else");
        await settle();
        expect(holder.text("a")).toBe("mine");
        expect(holder.text("new/b")).toBe("new");
    });

    it("what somebody else typed since is not undone, but merged", async () => {
        const { fs, holder } = await setup({ "a": "1\n2\n3\n4\n5\n" });
        const base = await fs.readFile("/a");
        const other = await join(holder);
        await other.fs.writeChecked("/a", "1\n2\n3\n4\nfive\n", base);
        await settle();
        const mine = "one\n2\n3\n4\n5\n";
        await expect(fs.writeChecked("/a", mine, base)).rejects.toEqual(conflict);
        // As the session manager goes on
        const theirs = await fs.readFile("/a");
        expect(theirs).toBe("1\n2\n3\n4\nfive\n");
        expect(fs.merge(base, mine, theirs)).toEqual({ start: 4, remove: 1, lines: ["five"] });
        expect(fs.merge(base, "1\n2\n3\n4\nV\n", theirs)).toBe("conflict");
        await fs.writeChecked("/a", "one\n2\n3\n4\nfive\n", theirs);
        await settle();
        for (const text of [holder.text("a"), await other.fs.readFile("/a")]) {
            expect(text).toBe("one\n2\n3\n4\nfive\n");
        }
    });

    it("gives back the text that the file has, if that is another one", async () => {
        const { fs, holder } = await setup({ "crlf": "a\r\nb\r\n" });
        expect(await fs.writeChecked("/crlf", "a\nb\nc\n", "a\r\nb\r\n")).toBe("a\r\nb\r\nc\r\n");
        expect(await fs.writeChecked("/new", "\ufeffx", undefined)).toBe("x");
        await settle();
        expect(holder.text("crlf")).toBe("a\r\nb\r\nc\r\n");
        expect(await fs.readFile("/crlf")).toBe(holder.text("crlf"));
    });

    it("an unchecked write replaces only what was read", async () => {
        const { fs, holder } = await setup({ "a": "theirs" });
        await expect(fs.writeFile("/a", "mine")).rejects.toEqual(conflict);
        await fs.readFile("/a");
        await fs.writeFile("/a", "mine");
        await fs.writeFile("/a", "again");
        await settle();
        holder.files.get("a")!.insert(0, "x");
        await settle();
        await expect(fs.writeFile("/a", "over it")).rejects.toEqual(conflict);
        expect(holder.text("a")).toBe("xagain");
        await fs.writeFile("/b", "new");
        await settle();
        expect(holder.text("b")).toBe("new");
    });

    it("does not create a file while nobody has answered, or under a name that clashes", async () => {
        const { fs, holder, session, cut } = await setup({ "Readme": "x", "dir/file": "x" });
        await expect(fs.writeChecked("/README", "y", undefined)).rejects.toMatchObject({ code: "exists" });
        await expect(fs.writeChecked("/dir", "y", undefined)).rejects.toMatchObject({ code: "exists" });
        await expect(fs.writeChecked("/a:b", "y", undefined)).rejects.toMatchObject({ code: "unsupported" });
        cut();
        await until(() => session.state === "offline");
        await expect(fs.writeChecked("/new", "y", undefined)).rejects.toMatchObject({ code: "disconnected" });
        await expect(fs.writeFile("/new", "y")).rejects.toMatchObject({ code: "disconnected" });
        expect([...holder.files.keys()].sort()).toEqual(["Readme", "dir/file"]);
    });

    it("refuses what a session cannot do, with words for the user", async () => {
        const { fs, holder } = await setup({ "a": "x" });
        for (const attempt of [fs.deleteFile("/a"), fs.rename("/a"), fs.readFile("/a", true), fs.writeFile("/a", "y", true),
            fs.readBytes("/a"), fs.openFile("/a")]) {
            await expect(attempt).rejects.toMatchObject({ code: "unsupported", message: expect.stringMatching(/session/) });
        }
        expect(fs.refuses.rename).toMatch(/only be done on the computer that shares the folder/);
        // File:Copy asks this way whether the new name is free
        await expect(fs.readFile("/free", true)).rejects.toBe(404);
        await settle();
        expect(holder.text("a")).toBe("x");
    });

    it("respects a participant that may not write", async () => {
        const { fs } = await setup({ "a": "x" }, {}, { participant: { ...LOCAL_PERSON, permissions: ["read"] } });
        await expect(fs.writeChecked("/a", "y", "x")).rejects.toMatchObject({ code: "permission" });
    });

    it("puts no text of a file into an error", async () => {
        const { fs } = await setup({ "a": "SECRET" });
        for (const attempt of [fs.writeChecked("/a", "HIDDEN", "PRIVATE"), fs.writeFile("/a", "HIDDEN"), fs.readFile("/a", true)]) {
            const error = await attempt.catch((reason) => reason) as Error;
            expect(`${error.message} ${error.stack} ${(error.cause as Error)?.message}`).not.toMatch(/SECRET|HIDDEN|PRIVATE/);
        }
    });
});

describe("limits and names", () => {
    it("a file that is too large can be read and made smaller, not larger, and the user is told", async () => {
        const { fs, holder, troubles } = await setup({ "big": "x".repeat(30), "small": "x" }, {}, { maxFileBytes: 20 });
        expect(troubles).toEqual([{ kind: "too-large", path: "/big" }]);
        const text = await fs.readFile("/big");
        await expect(fs.writeChecked("/big", text + "y", text)).rejects.toMatchObject({ code: "too-large" });
        await fs.writeChecked("/big", "less", text);
        await expect(fs.writeChecked("/new", "x".repeat(21), undefined)).rejects.toMatchObject({ code: "too-large" });
        await settle();
        expect(holder.text("big")).toBe("less");
        holder.files.get("small")!.insert(0, "x".repeat(40));
        await settle();
        expect(troubles.at(-1)).toEqual({ kind: "too-large", path: "/small" });
    });

    it("files whose names are one on many disks are listed and read, and the user is told once", async () => {
        const { fs, holder, troubles } = await setup({ "a.txt": "small", "A.txt": "capital" });
        const clash = { kind: "clash", paths: ["/A.txt", "/a.txt"] };
        expect(troubles).toEqual([clash]);
        expect([await fs.readFile("/a.txt"), await fs.readFile("/A.txt")]).toEqual(["small", "capital"]);
        await fs.writeChecked("/a.txt", "new", "small");
        holder.put("other", "x");
        await settle();
        expect(troubles).toEqual([clash]);
        expect(holder.text("A.txt")).toBe("capital");
    });
});

describe("watching", () => {
    it("tells about others' changes and not about the editor's own save, without polling", async () => {
        const holder = await hold({ "a": "one", "b": "x" });
        // The other side's three changes arrive one by one, each after its own decryption. With no
        // delay the first could be told before the last had come (seen about one run in three)
        const { fs } = await join(holder, { notifyDelay: 40 });
        const settle = async () => {
            await quiet();
            await new Promise((resolve) => setTimeout(resolve, 120));
            await quiet();
        };
        const heard: string[] = [];
        const watcher = (path: FsPath, kind: string) => void heard.push(`${kind} ${path}`);
        fs.watchFile("/a", watcher);
        const before = await fs.getCacheTag("/a");
        await fs.writeChecked("/a", "two", "one");
        await settle();
        expect(heard).toEqual([]);
        expect(await fs.getCacheTag("/a")).not.toBe(before);
        // Three changes, told once
        for (const letter of "xyz") {
            holder.files.get("a")!.insert(0, letter);
        }
        holder.files.get("b")!.insert(0, "x");
        await settle();
        expect(heard).toEqual(["changed /a"]);
        // As in `local.ts`: not the editor's save
        await fs.readFile("/a");
        await fs.writeFile("/a", "by a command");
        await settle();
        expect(heard).toEqual(["changed /a", "changed /a"]);
        fs.unwatchFile("/a", watcher);
        holder.files.get("a")!.insert(0, "x");
        await settle();
        expect(heard).toHaveLength(2);
    });

    it("tells of a file that is gone, and then drops the watcher; one that came back has only changed", async () => {
        const { fs, holder } = await setup({ "a": "one", "b": "one" });
        const heard: string[] = [];
        const watcher = (path: FsPath, kind: string) => void heard.push(`${kind} ${path}`);
        fs.watchFile("/a", watcher);
        fs.watchFile("/b", watcher);
        holder.files.delete("a");
        holder.doc.transact(() => {
            holder.files.delete("b");
            holder.put("b", "two");
        });
        await settle();
        expect(heard.sort()).toEqual(["changed /b", "deleted /a"]);
        await expect(fs.readFile("/a")).rejects.toBe(404);
        expect(await fs.readFile("/b")).toBe("two");
        holder.put("a", "again");
        await settle();
        expect(heard).toHaveLength(2);
    });

    it("gives the new list when files come and go, without the closed ones", async () => {
        const { fs, holder } = await setup({ "a": "one" });
        const lists: FsPath[][] = [];
        fs.watchFileList((files) => lists.push(files));
        holder.files.get("a")!.insert(0, "x");
        await settle();
        expect(lists).toEqual([]);
        holder.put("b", "x");
        holder.put(".git/HEAD", "x");
        await settle();
        expect(lists.at(-1)).toEqual(["/a", "/b"]);
        holder.files.delete("a");
        await settle();
        expect(lists.at(-1)).toEqual(["/b"]);
    });
});

describe("the end of a session", () => {
    it("is told, and nothing is read, written or said to be missing afterwards", async () => {
        const { fs, holder, troubles, storage, session } = await setup({ "a": "one" });
        const watcher = vi.fn();
        fs.watchFile("/a", watcher);
        holder.files.get("a")!.insert(0, "x");
        holder.revoke();
        await session.closed;
        await settle();
        expect(troubles).toEqual([{ kind: "ended", reason: "revoked" }]);
        for (const attempt of [fs.readFile("/a"), fs.readFile("/nothing"), fs.listFiles(), fs.writeChecked("/a", "y", "xone"), fs.writeChecked("/b", "y", undefined)]) {
            await expect(attempt).rejects.toMatchObject({ code: "disconnected" });
        }
        expect(watcher).not.toHaveBeenCalled();
        expect(await storage.records()).toEqual([]);
    });
});

it("keeps unsaved text through the recovery store it is given", async () => {
    const values = new Map<string, string>();
    const storage = {
        get length() {
            return values.size;
        },
        key: (i: number) => [...values.keys()][i] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key)
    };
    const recovery = recoveryStore(storage, { put: async () => {}, delete: async () => {}, all: async () => [] }, "local-id", "tab");
    const { fs } = await setup({ "a": "one" }, { recovery });
    fs.recovery!.keep("/a", "unsaved", "one");
    expect(await fs.recovery!.list()).toMatchObject([{ path: "/a", text: "unsaved", base: "one" }]);
});

describe("a project that another tab has deleted", () => {
    it("takes no more writes, which would go to the other device", async () => {
        const holder = await hold({ "a.txt": "one\n" });
        let gone = false;
        const { fs, session } = await join(holder, { gone: () => gone });
        await fs.readFile("/a.txt" as FsPath);
        await fs.writeFile("/a.txt" as FsPath, "two\n");
        gone = true;
        await expect(fs.writeFile("/a.txt" as FsPath, "three\n")).rejects.toMatchObject({ code: "disconnected" });
        await expect(fs.writeChecked("/new.txt" as FsPath, "x", undefined)).rejects.toMatchObject({ code: "disconnected" });
        expect(await session.closed).toBe("left");
        await quiet();
        expect(holder.text("a.txt")).toBe("two\n");
    });
});
