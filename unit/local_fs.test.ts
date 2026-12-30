/** The local folder backend: what it may write, and what it reports */
import { expect, test, vi } from "vitest";
import { LocalFs, type LocalFsEnvironment } from "../app/js/fs/local.ts";
import { FakeDirectory } from "./fake_fs";

async function setup(files: Record<string, string> = {}, environment: Partial<LocalFsEnvironment> = {}, root = new FakeDirectory()) {
    const handles = new Map<string, Awaited<ReturnType<FakeDirectory["put"]>>>();
    for (const [path, content] of Object.entries(files)) {
        handles.set(path, await root.put(path, content));
    }
    let state: string | undefined;
    const fs = new LocalFs(root as unknown as FileSystemDirectoryHandle, {
        state: { read: async () => state, write: async (json) => void (state = json) },
        ...environment
    });
    return { fs, root, file: (path: string) => handles.get(path)! };
}

const conflict = expect.objectContaining({ code: "conflict" });

test("only a file that certainly does not exist is reported as not found", async () => {
    const { fs, root, file } = await setup({ "/a": "x", "/locked": "x" });
    await expect(fs.readFile("/nothing")).rejects.toBe(404);
    await expect(fs.readFile("/dir/nothing")).rejects.toBe(404);
    file("/locked").failRead = "NotReadableError";
    await expect(fs.readFile("/locked")).rejects.toMatchObject({ code: "io" });
    file("/locked").failRead = "NotAllowedError";
    await expect(fs.readFile("/locked")).rejects.toMatchObject({ code: "permission" });
    root.gone = true;
    await expect(fs.readFile("/a")).rejects.toMatchObject({ code: "disconnected" });
    await expect(fs.listFiles()).rejects.toMatchObject({ code: "disconnected" });
});

test("paths that leave the folder are refused", async () => {
    const { fs } = await setup();
    for (const path of ["/../x", "/a/../../x", "/a//b", "/a/", "/", "/a\\b"]) {
        await expect(fs.readFile(path), path).rejects.toMatchObject({ code: "io" });
        await expect(fs.writeChecked(path, "x", undefined), path).rejects.toMatchObject({ code: "io" });
    }
});

test("text is strict UTF-8; bytes are passed through", async () => {
    const { fs, file } = await setup({ "/a": "" });
    file("/a").data = new Uint8Array([0xff, 0, 0x81]);
    await expect(fs.readFile("/a")).rejects.toMatchObject({ code: "unsupported" });
    expect(await fs.readFile("/a", true)).toBe("\xff\x00\x81");
    expect(await fs.readBytes("/a")).toEqual(new Uint8Array([0xff, 0, 0x81]));
});

test("a file is only replaced when its content has been seen", async () => {
    const { fs, file } = await setup({ "/a": "theirs" });
    // Never read
    await expect(fs.writeFile("/a", "mine")).rejects.toEqual(conflict);
    await fs.readFile("/a");
    expect(fs.baseOf("/a")).toMatchObject({ size: 6, modified: file("/a").modified, digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    await fs.writeFile("/a", "mine");
    // Changed since, with the same size
    file("/a").set("them");
    await expect(fs.writeFile("/a", "again")).rejects.toEqual(conflict);
    expect(file("/a").text).toBe("them");
    // Writing what is already there is nothing to refuse
    await fs.writeFile("/a", "them");
});

test("a checked write needs the expected text, or no file", async () => {
    const { fs, file } = await setup({ "/a": "base" });
    await expect(fs.writeChecked("/a", "mine", "something else")).rejects.toEqual(conflict);
    await expect(fs.writeChecked("/a", "mine", undefined)).rejects.toEqual(conflict);
    await fs.writeChecked("/a", "mine", "base");
    expect(file("/a").text).toBe("mine");
    await fs.writeChecked("/new/b", "new", undefined);
    expect(await fs.readFile("/new/b")).toBe("new");
});

test("a change while the temporary file is written is not overwritten", async () => {
    const { fs, file } = await setup({ "/a": "base" });
    file("/a").onWritten = () => file("/a").set("theirs");
    await expect(fs.writeChecked("/a", "mine", "base")).rejects.toEqual(conflict);
    expect(file("/a").text).toBe("theirs");
});

test("a write that fails part-way leaves the old content, and no empty new file", async () => {
    const { fs, root, file } = await setup({ "/a": "old" });
    file("/a").failWrite = "QuotaExceededError";
    await expect(fs.writeChecked("/a", "new", "old")).rejects.toMatchObject({
        message: expect.stringContaining("QuotaExceededError")
    });
    expect(file("/a").text).toBe("old");

    const create = root.getFileHandle.bind(root);
    root.getFileHandle = async (name, options) => {
        const handle = await create(name, options);
        handle.failWrite = "QuotaExceededError";
        return handle;
    };
    await expect(fs.writeChecked("/b", "new", undefined)).rejects.toMatchObject({ code: "io" });
    expect([...root.entries.keys()]).toEqual(["a"]);
});

test("a byte order mark is kept", async () => {
    const { fs, file } = await setup({ "/a": "\ufeffone" });
    expect(await fs.readFile("/a")).toBe("one");
    await fs.writeChecked("/a", "two", "one");
    expect(file("/a").text).toBe("\ufefftwo");
});

test("a file changed since it was read is not deleted", async () => {
    const { fs, root, file } = await setup({ "/a": "one", "/b": "unread" });
    await fs.readFile("/a");
    file("/a").set("two");
    await expect(fs.deleteFile("/a")).rejects.toEqual(conflict);
    await fs.readFile("/a");
    await fs.deleteFile("/a");
    await fs.deleteFile("/b");
    await fs.deleteFile("/never");
    expect(root.entries.size).toBe(0);
});

test("rename copies the bytes, and asks before replacing", async () => {
    const { fs, root, file } = await setup({ "/a": "\ufeffone", "/b": "two" });
    await expect(fs.rename("/a", "/b")).rejects.toMatchObject({ code: "exists" });
    expect(file("/b").text).toBe("two");
    await fs.rename("/a", "/b", { overwrite: true });
    expect(file("/b").text).toBe("\ufeffone");
    expect([...root.entries.keys()]).toEqual(["b"]);
    await expect(fs.rename("/a", "/c")).rejects.toBe(404);
});

test("on a case-insensitive disk a change of capitals is not a rename to a new file", async () => {
    const { fs, root } = await setup({ "/Dir/a.txt": "x" }, {}, new FakeDirectory("root", true));
    expect(await fs.isSameFile("/Dir/a.txt", "/Dir/A.txt")).toBe(true);
    expect(await fs.isSameFile("/Dir/a.txt", "/dir/a.txt")).toBe(true);
    expect(await fs.isSameFile("/Dir/a.txt", "/Dir/b.txt")).toBe(false);
    await expect(fs.rename("/Dir/a.txt", "/Dir/A.txt", { overwrite: true })).rejects.toMatchObject({ code: "unsupported" });
    expect(await fs.readFile("/Dir/a.txt")).toBe("x");
    expect(root.entries.size).toBe(1);

    const sensitive = await setup({ "/a.txt": "x", "/A.txt": "y" });
    expect(await sensitive.fs.isSameFile("/a.txt", "/A.txt")).toBe(false);
});

test("stat tells files, directories and nothing apart", async () => {
    const { fs } = await setup({ "/d/a": "abc" });
    expect(await fs.stat("/d/a")).toMatchObject({ kind: "file", size: 3 });
    expect(await fs.stat("/d")).toMatchObject({ kind: "directory" });
    await expect(fs.stat("/e")).rejects.toBe(404);
    const version = (await fs.stat("/d/a")).version;
    await expect(fs.writeBytes("/d/a", new Uint8Array([1]), { ifVersion: "old" })).rejects.toEqual(conflict);
    await expect(fs.writeBytes("/d/a", new Uint8Array([1]), { ifAbsent: true })).rejects.toEqual(conflict);
    await fs.writeBytes("/d/a", new Uint8Array([1]), { ifVersion: version });
});

test("the editor state is kept outside the folder", async () => {
    const { fs, root } = await setup();
    await expect(fs.readFile("/.zedstate")).rejects.toBe(404);
    await fs.writeFile("/.zedstate", "{}");
    expect(await fs.readFile("/.zedstate")).toBe("{}");
    expect(root.entries.size).toBe(0);
});

test("the watcher reports changes by others once, and a deletion only when it lasts", async () => {
    const { fs, root, file } = await setup({ "/a": "one" });
    const seen: string[] = [];
    const callback = (_path: string, kind: string) => seen.push(kind);
    await fs.readFile("/a");
    fs.watchFile("/a", callback);
    await fs.poll();
    await fs.writeChecked("/a", "own", "one");
    await fs.poll();
    expect(seen).toEqual([]);

    file("/a").set("theirs");
    // Somebody else reading it must not hide the change
    await fs.readFile("/a");
    await fs.poll();
    await fs.poll();
    expect(seen).toEqual(["changed"]);

    // Removed and put back at once, as some programs save
    const kept = file("/a");
    await root.removeEntry("a");
    await fs.poll();
    root.entries.set("a", kept);
    await fs.poll();
    expect(seen).toEqual(["changed"]);

    await root.removeEntry("a");
    await fs.poll();
    await fs.poll();
    await fs.poll();
    expect(seen).toEqual(["changed", "deleted"]);
    fs.unwatchFile("/a", callback);
});

test("a folder that goes away does not report its files as deleted", async () => {
    const report = vi.fn();
    const { fs, root } = await setup({ "/a": "one" }, { report });
    const callback = vi.fn();
    await fs.readFile("/a");
    fs.watchFile("/a", callback);
    root.gone = true;
    await fs.poll();
    await fs.poll();
    await fs.poll();
    expect(callback).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith("disconnected");
    fs.unwatchFile("/a", callback);
});

test("a slow listing is handed over in part and then whole", async () => {
    const { fs, root } = await setup({ "/a": "", "/d/b": "" });
    const d = await root.getDirectoryHandle("d");
    const values = d.values.bind(d);
    d.values = async function* () {
        await new Promise((resolve) => setTimeout(resolve, 50));
        yield* values();
    };
    const whole = new Promise<string[]>((resolve) => {
        void fs.listFilesSoon(10, resolve).then((first) => expect(first).toEqual(["/a"]));
    });
    expect((await whole).sort()).toEqual(["/a", "/d/b"]);
});

test("a listing cut short says so", async () => {
    const report = vi.fn();
    const { fs } = await setup({ "/a": "", "/b": "", "/c": "" }, { report, limits: { maxFiles: 2 } });
    expect(await fs.listFiles()).toHaveLength(2);
    expect(report).toHaveBeenCalledWith("truncated");
});

test("a file too large to open is refused before it is read, and a failed listing is empty at start", async () => {
    const { fs, root, file } = await setup({ "/big": "" });
    const read = vi.fn();
    file("/big").getFile = async () => ({ size: 21 * 1024 * 1024, lastModified: 1, arrayBuffer: read }) as unknown as File;
    await expect(fs.readFile("/big")).rejects.toMatchObject({ code: "too-large" });
    expect(read).not.toHaveBeenCalled();
    root.gone = true;
    expect(await fs.listFilesSoon(1000, () => {})).toEqual([]);
});

test("whoever wants to know is told before and after every change, and of nothing else", async () => {
    const seen: string[] = [];
    const root = new FakeDirectory();
    const { fs } = await setup({ "/a": "one", "/b": "two" }, {
        changing: async () => void seen.push([...root.entries.values()].map((entry) => entry.name + "=" + ("text" in entry ? entry.text : "")).join())
    }, root);
    const told = () => seen.splice(0);
    await fs.readFile("/a");
    await fs.listFiles();
    await fs.writeFile("/.zedstate", "{}");
    // The same text again
    await fs.writeChecked("/a", "one", "one");
    await expect(fs.writeChecked("/a", "mine", "other")).rejects.toEqual(conflict);
    expect(told()).toEqual([]);
    await fs.writeChecked("/a", "1", "one");
    expect(told()).toEqual(["a=one,b=two", "a=1,b=two"]);
    await fs.deleteFile("/b");
    expect(told()).toEqual(["a=1,b=two", "a=1"]);
    await fs.rename("/a", "/c");
    expect(told()).toEqual(["a=1", "a=1,c=1", "a=1,c=1", "c=1"]);
});

test("nothing is changed if the change cannot be noted", async () => {
    const { fs, root, file } = await setup({ "/a": "one" }, { changing: () => Promise.reject(new Error("no record")) });
    await expect(fs.writeChecked("/a", "1", "one")).rejects.toMatchObject({ code: "io", message: expect.stringContaining("no record") });
    await expect(fs.writeFile("/new", "1")).rejects.toMatchObject({ code: "io" });
    await expect(fs.deleteFile("/a")).rejects.toMatchObject({ code: "io" });
    expect(file("/a").text).toBe("one");
    expect([...root.entries.keys()]).toEqual(["a"]);
});
