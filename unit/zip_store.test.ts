/** Unpacked zip projects in the private storage, and making the zip again */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { contentsHash } from "../app/js/zip/contents_hash.ts";
import type { ProjectFile } from "../app/js/zip/paths.ts";
import { openZip } from "../app/js/zip/read.ts";
import { holdsContents, isChanged, ProjectStore } from "../app/js/zip/store.ts";
import { MAX_ZIP_FILES, writeZip } from "../app/js/zip/write.ts";
import { FakeLocks, FakeStorage } from "./support/fake_storage";
import { blob, zipBytes, zipOf } from "./support/zip_bytes";

const fixture = blob(new Uint8Array(readFileSync(path.join(import.meta.dirname, "fixtures/zip/infozip-folders.zip"))));
const contents = JSON.parse(readFileSync(path.join(import.meta.dirname, "fixtures/zip/contents.json"), "utf8")) as { hash: string; paths: string[] };

let storage: FakeStorage;
let locks: FakeLocks;
let store: ProjectStore;
const open = (root = storage) => ProjectStore.open(root as unknown as FileSystemDirectoryHandle, locks);

beforeEach(async () => {
    storage = new FakeStorage();
    locks = new FakeLocks();
    store = await open();
});

const text = async (file: ProjectFile) => new TextDecoder().decode(await file.read());
const file = (name: string, content = ""): ProjectFile => ({ path: name, read: async () => new TextEncoder().encode(content) });

async function edit(id: string, name: string, content: string) {
    await (await store.folder(id) as unknown as FakeStorage).put(name, content);
}

describe("making a zip", () => {
    it("opens again to the same files and the same hash", async () => {
        const files = await openZip(fixture);
        const { zip, hash } = await writeZip(files);
        expect(hash).toBe(contents.hash);
        const again = await openZip(zip);
        expect(again.map((entry) => entry.path)).toEqual(contents.paths);
        expect(await contentsHash(again)).toBe(hash);
        for (const [i, entry] of again.entries()) {
            expect(await entry.read()).toEqual(await files[i]!.read());
        }
    });

    it("gives the same bytes for the same files, in any order and time zone", async () => {
        const bytes = async (files: ProjectFile[]) => Buffer.from(await (await writeZip(files)).zip.arrayBuffer());
        // Names that an object would put in another order, or lose
        const files = [file("b", "1"), file("10", "2"), file("9", "3"), file("__proto__", "4"), file("a/constructor", "5")];
        const zone = process.env.TZ;
        const first = await bytes(files);
        try {
            process.env.TZ = "Pacific/Kiritimati";
            expect((await bytes([...files].reverse())).equals(first)).toBe(true);
        } finally {
            process.env.TZ = zone ?? "";
            if (zone === undefined) {
                delete process.env.TZ;
            }
        }
        expect((await openZip(blob(new Uint8Array(first)))).map((entry) => entry.path)).toEqual(["10", "9", "__proto__", "a/constructor", "b"]);
    });

    it("other programs open it", async () => {
        const folder = mkdtempSync(path.join(tmpdir(), "jzed-zip-"));
        try {
            const { zip } = await writeZip(await openZip(fixture));
            const target = path.join(folder, "made.zip");
            writeFileSync(target, new Uint8Array(await zip.arrayBuffer()));
            const names = JSON.parse(execFileSync("python3", ["-I", "-c",
                "import json, sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps(z.namelist()))", target], { encoding: "utf8" })) as string[];
            expect(names).toEqual(contents.paths);
            execFileSync("unzip", ["-q", target, "-d", folder], { env: { ...process.env, LC_ALL: "C.UTF-8" } });
            expect(readdirSync(folder)).toContain("\u{1f389} party.txt");
        } finally {
            rmSync(folder, { recursive: true });
        }
    });

    it("refuses what openZip would refuse", async () => {
        await expect(writeZip([file("a\\b")])).rejects.toMatchObject({ code: "path-backslash" });
        await expect(writeZip([file("a\ud800")])).rejects.toMatchObject({ code: "path-encoding" });
        await expect(writeZip([file("a"), file("A")])).rejects.toMatchObject({ code: "same-name" });
        await expect(writeZip(Array.from({ length: MAX_ZIP_FILES + 1 }, (_, i) => file("f" + i)))).rejects.toMatchObject({ code: "cannot-write" });
        const huge = { path: "x", read: async () => ({ length: 4_000_000_001 }) as Uint8Array<ArrayBuffer> };
        await expect(writeZip([huge])).rejects.toMatchObject({ code: "cannot-write" });
    });

    it("holds one file at a time", async () => {
        let reading = 0;
        const files = ["a", "b", "c"].map((name) => ({
            path: name,
            async read() {
                expect(++reading).toBe(1);
                await Promise.resolve();
                reading--;
                return new Uint8Array(1);
            }
        }));
        await writeZip(files);
    });
});

describe("the store", () => {
    it("unpacks a zip, and has the same hash and files as the zip", async () => {
        const record = await store.unpack(fixture, "site.zip");
        expect(record).toMatchObject({ name: "site.zip", source: { kind: "zip", name: "site.zip" }, hasZip: true, version: 2, hashOpened: contents.hash, hashSaved: null });
        expect(isChanged(record)).toBe(false);
        const files = await store.files(record.id);
        expect(files.map((entry) => entry.path)).toEqual(contents.paths);
        expect(await contentsHash(files)).toBe(contents.hash);
        expect(await text(files.find((entry) => entry.path.endsWith("naïve file.txt"))!)).toBe("café\n");
        // All of it in one folder of its own, also for a tab that opens later
        expect([...storage.entries.keys()]).toEqual(["zip-projects"]);
        expect(await (await open()).list()).toEqual([record]);
    });

    it("keeps where a project came from", async () => {
        const origin = { kind: "github", owner: "o", repo: "r", ref: "main", commit: "c0ffee" } as const;
        const { id } = await store.create([file("a/b", "1")], "r", origin);
        expect((await store.get(id)).source).toEqual(origin);
        await expect(store.create([file("a"), file("A")], "r", origin)).rejects.toMatchObject({ code: "same-name" });
        await expect(store.create([file("../a")], "r", origin)).rejects.toMatchObject({ code: "path-outside" });
        expect(await store.list()).toHaveLength(1);
    });

    it("knows whether the zip has the latest changes", async () => {
        const { id } = await store.unpack(fixture, "site.zip");
        await edit(id, "README.md", "new");
        expect(isChanged(await store.markChanged(id))).toBe(true);
        const made = await store.makeZip(id);
        expect(made.hash).not.toBe(contents.hash);
        expect(await contentsHash(await openZip(made.zip))).toBe(made.hash);
        const saved = await store.recordSaved(id, made, true);
        expect(saved).toMatchObject({ hashOpened: contents.hash, hashSaved: made.hash });
        expect(isChanged(saved)).toBe(false);
        expect(isChanged(await store.get(id))).toBe(false);
    });

    it("a change while the zip is made and saved is still a change", async () => {
        const { id } = await store.unpack(fixture, "site.zip");
        await store.markChanged(id);
        const made = await store.makeZip(id);
        await store.markChanged(id);
        expect(isChanged(await store.recordSaved(id, made, true))).toBe(true);
    });

    it("counts changes that two tabs make at once", async () => {
        const { id } = await store.unpack(fixture, "site.zip");
        const other = await open();
        await Promise.all([store.markChanged(id), other.markChanged(id), store.markChanged(id)]);
        expect((await store.get(id)).revision).toBe(3);
    });

    it("finds a project by the zip that was opened and by the one saved last", async () => {
        const first = await store.unpack(fixture, "site.zip");
        await store.unpack(zipOf({ name: "other" }), "other.zip");
        await edit(first.id, "README.md", "new");
        await store.markChanged(first.id);
        const made = await store.makeZip(first.id);
        expect(await store.findByHash(made.hash)).toBeNull();
        await store.recordSaved(first.id, made, true);
        expect((await store.findByHash(made.hash))?.id).toBe(first.id);
        expect((await store.findByHash(contents.hash))?.id).toBe(first.id);
        expect(await store.findByHash("0".repeat(64))).toBeNull();
    });

    it("a project holds what a zip has only if it has not changed since that one, and is then preferred", async () => {
        const first = await store.unpack(fixture, "site.zip");
        expect(holdsContents(first, contents.hash)).toBe(true);
        expect(holdsContents(await store.markChanged(first.id), contents.hash)).toBe(false);
        await edit(first.id, "README.md", "new");
        const made = await store.makeZip(first.id);
        const saved = await store.recordSaved(first.id, made, true);
        // Not marked as changed, and still not what was opened
        expect([isChanged(saved), holdsContents(saved, made.hash), holdsContents(saved, contents.hash)]).toEqual([false, true, false]);
        const second = await store.unpack(fixture, "site.zip");
        await store.unpack(zipOf({ name: "other" }), "other.zip");
        expect((await store.findByHash(contents.hash))?.id).toBe(second.id);
        await store.recordSaved(second.id, { ...made, revision: (await store.markChanged(second.id)).revision - 1 }, true);
        expect((await store.findByHash(made.hash))?.id).toBe(first.id);
    });

    it("leaves out Chrome's temporary files, which the storage lists too", async () => {
        const { id } = await store.unpack(zipOf({ name: "a" }, { name: "b.crswap" }), "x.zip");
        await edit(id, "a.crswap", "half");
        expect((await store.files(id)).map((entry) => entry.path)).toEqual(["a"]);
    });

    it("deletes a project completely, and only that one", async () => {
        const one = await store.unpack(fixture, "one.zip");
        const two = await store.unpack(fixture, "two.zip");
        await store.delete(one.id);
        expect((await store.list()).map((record) => record.id)).toEqual([two.id]);
        expect(storage.paths().filter((name) => !name.includes(two.id))).toEqual([]);
        for (const action of [() => store.get(one.id), () => store.files(one.id), () => store.markChanged(one.id), () => store.get("../x")]) {
            await expect(action()).rejects.toMatchObject({ code: "unknown-project" });
        }
        await store.delete(one.id);
        await store.delete("no id");
        await store.delete(two.id);
        expect(storage.paths()).toEqual([]);
        expect((await storage.getDirectoryHandle("zip-projects")).entries.size).toBe(0);
    });
});

describe("what goes wrong while unpacking", () => {
    it("a zip that is refused halfway leaves nothing", async () => {
        const zip = zipOf({ name: "a", data: "12345" }, { name: "b", data: "12345", crc: 1 });
        await expect(store.unpack(zip, "x.zip")).rejects.toMatchObject({ code: "wrong-checksum" });
        await expect(store.unpack(zipOf({ name: "a", data: "12345" }), "x.zip", { files: 1, bytes: 4 })).rejects.toMatchObject({ code: "too-large" });
        expect((await storage.getDirectoryHandle("zip-projects")).entries.size).toBe(0);
    });

    it("a full disk leaves nothing", async () => {
        Object.assign(storage.power, { writes: 3, error: "QuotaExceededError" });
        await expect(store.unpack(fixture, "x.zip")).rejects.toMatchObject({ code: "storage-full" });
        expect((await storage.getDirectoryHandle("zip-projects")).entries.size).toBe(0);
    });

    // After each file, and with the record created but not yet written (9 files, then the record)
    it.each([0, 1, 5, 8, 9])("a tab that dies after %i files leaves no project, and what is left is cleaned up", async (writes) => {
        const kept = await store.unpack(fixture, "kept.zip");
        storage.power.writes = writes;
        await expect(store.unpack(fixture, "x.zip")).rejects.toMatchObject({ code: "storage" });
        storage.power.writes = Infinity;

        const later = await open();
        const folder = await storage.getDirectoryHandle("zip-projects");
        expect(folder.entries.size).toBe(2);
        expect(await later.list()).toEqual([kept]);
        expect(await later.cleanUp()).toBe(1);
        expect([...folder.entries.keys()]).toEqual([kept.id]);
        expect(await contentsHash(await later.files(kept.id))).toBe(contents.hash);
        expect(await later.cleanUp()).toBe(0);
    });

    it("a delete that is interrupted leaves no project either", async () => {
        const { id } = await store.unpack(fixture, "x.zip");
        const folder = await storage.getDirectoryHandle("zip-projects");
        const remove = folder.removeEntry;
        folder.removeEntry = () => Promise.reject(new DOMException("", "NoModificationAllowedError"));
        await expect(store.delete(id)).rejects.toMatchObject({ code: "storage" });
        folder.removeEntry = remove;
        expect(await store.list()).toEqual([]);
        expect(await store.cleanUp()).toBe(1);
        expect(storage.paths()).toEqual([]);
    });

    it("cleaning up passes over a project that another tab is unpacking", async () => {
        let go!: () => void;
        const waiting = new Promise<void>((resolve) => go = resolve);
        const slow: ProjectFile = { path: "b", read: async () => (await waiting, new Uint8Array(1)) };
        const unpacking = store.create([file("a", "1"), slow], "x.zip", { kind: "zip", name: "x.zip" });
        await expect.poll(() => storage.paths().length).toBe(1);
        expect(await (await open()).cleanUp()).toBe(0);
        go();
        const { id } = await unpacking;
        expect((await store.files(id)).map((entry) => entry.path)).toEqual(["a", "b"]);
    });

    it("cleaning up never removes files with a record that it cannot read, nor anything else", async () => {
        const { id } = await store.unpack(fixture, "x.zip");
        const folder = await storage.getDirectoryHandle("zip-projects");
        const project = await folder.getDirectoryHandle(id);
        await folder.put("something else/file", "1");
        for (const record of ["{\"version\": 3}", "{\"version\": 2}", "{\"version\": 1}", "{broken"]) {
            await project.put("project.json", record);
            expect(await store.list()).toEqual([]);
            expect(await store.cleanUp()).toBe(0);
        }
        expect(storage.paths()).toHaveLength(contents.paths.length + 2);
    });
});

it("is empty only without any folder, be it a leftover", async () => {
    expect(await store.isEmpty()).toBe(true);
    const { id } = await store.unpack(zipOf({ name: "a", data: "1" }), "a.zip");
    expect(await store.isEmpty()).toBe(false);
    await (await storage.getDirectoryHandle("zip-projects")).getDirectoryHandle(id).then((project) => project.removeEntry("project.json"));
    expect(await store.list()).toEqual([]);
    expect(await store.isEmpty()).toBe(false);
    await store.cleanUp();
    expect(await store.isEmpty()).toBe(true);
});

it("the editor loads the code of zip projects late, and only these files know it", () => {
    const app = path.resolve(import.meta.dirname, "../app");
    const users = readdirSync(app, { recursive: true, encoding: "utf8" })
        .map((name) => name.split(path.sep).join("/"))
        .filter((name) => /\.(js|ts|html|json)$/.test(name) && !name.startsWith("js/zip/"))
        .map((name) => [name, readFileSync(path.join(app, name), "utf8")] as const)
        .filter(([, text]) => /["'](\.\.?\/)+zip\/|["']fflate|zip-projects/.test(text));
    expect(users.map(([name]) => name).sort()).toEqual(["js/fs/zip_choose.ts", "js/fs/zip_plugin.ts", "js/open_ui.js", "js/zip_commands.ts"]);
    for (const [name, text] of users) {
        // With import(), which makes a file of its own of it
        expect(text.replace(/import\("(\.\.?\/)+zip\/\w+\.ts"\)/g, ""), name).not.toMatch(/["'](\.\.?\/)+zip\/|["']fflate|zip-projects/);
    }
});

it("the licence of fflate is shipped", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const shipped = readFileSync(path.join(root, "app/js/zip/LICENSES.txt"), "utf8");
    const folder = path.join(root, "node_modules/fflate");
    expect(shipped).toContain(`fflate ${JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")).version}\n`);
    expect(shipped).toContain(readFileSync(path.join(folder, "LICENSE"), "utf8").trim());
    expect(readFileSync(path.join(root, "vite.config.ts"), "utf8")).toContain('"js/zip/LICENSES.txt"');
});
