/** Browser projects: records of both versions, names, and what is left out of a real folder */
import { beforeEach, describe, expect, it } from "vitest";
import { copyInto, lookInto, Refusals, type Copied } from "../app/js/zip/copy_out.ts";
import { projectNameError, readmeText } from "../app/js/zip/new_project.ts";
import type { ProjectFile } from "../app/js/zip/paths.ts";
import { checkOf, newProgress } from "../app/js/zip/progress.ts";
import { holdsContents, isChanged, projectAddress, ProjectStore, readStored } from "../app/js/zip/store.ts";
import { FakeLocks, FakeStorage } from "./support/fake_storage";
import { zipOf } from "./support/zip_bytes";

const file = (path: string, content = path): ProjectFile => ({ path, read: async () => new TextEncoder().encode(content) });

describe("the store", () => {
    let storage: FakeStorage;
    let locks: FakeLocks;
    let store: ProjectStore;
    const open = () => ProjectStore.open(storage as unknown as FileSystemDirectoryHandle, locks);
    beforeEach(async () => {
        storage = new FakeStorage();
        locks = new FakeLocks();
        store = await open();
    });

    const ID = "0b0e1c5a-1234-4abc-8def-000000000001";
    /** As the first version wrote it (app/js/zip/store.ts in 935a057) */
    const OLD = {
        version: 1, id: ID, name: "site.zip", origin: { kind: "file" }, hashOpened: "0", hashSaved: null,
        revision: 3, savedRevision: 0, opened: 1000, changed: 2000, saved: null
    };
    async function written(id: string): Promise<unknown> {
        const project = await (await storage.getDirectoryHandle("zip-projects")).getDirectoryHandle(id);
        return JSON.parse(await (await (await project.getFileHandle("project.json")).getFile()).text());
    }

    it("a project of the first version has a zip and its old address, and stays one that that version can read", async () => {
        await storage.put(`zip-projects/${ID}/files/a.txt`, "changed");
        await storage.put(`zip-projects/${ID}/project.json`, JSON.stringify(OLD));
        const [record] = await store.list();
        expect(record).toMatchObject({ source: { kind: "zip", name: "site.zip" }, hasZip: true, revision: 3, savedRevision: 0 });
        expect(projectAddress(record!)).toBe("zip:" + ID);
        expect(isChanged(record!)).toBe(true);
        expect((await store.files(ID)).map(({ path }) => path)).toEqual(["a.txt"]);
        await store.markChanged(ID);
        expect(await written(ID)).toEqual({ ...OLD, revision: 4, changed: expect.any(Number) });
        await store.recordSaved(ID, { hash: "1", revision: 4 }, true);
        expect(await written(ID)).toEqual({ ...OLD, revision: 4, savedRevision: 4, hashSaved: "1", changed: expect.any(Number), saved: expect.any(Number) });
        expect(await store.cleanUp()).toBe(0);
    });

    it("new ones have the new address, whatever they come from, and are written with their source", async () => {
        for (const source of [{ kind: "new" }, { kind: "zip", name: "a.zip" }] as const) {
            const record = await store.create([file("a")], "a", source);
            expect(projectAddress(record)).toBe("browser:" + record.id);
            expect(await written(record.id)).toMatchObject({ version: 2, source });
        }
    });

    it("a record that is not complete, or from somewhere unknown, is not read", () => {
        const NEW = { ...OLD, version: 2, source: { kind: "new" }, hasZip: false };
        const GITHUB = { kind: "github", owner: "o", repo: "r", ref: "main", commit: "c" };
        for (const good of [OLD, NEW, { ...NEW, source: GITHUB }]) {
            expect(readStored(good, ID), JSON.stringify(good)).not.toBeNull();
        }
        for (const bad of [null, [], { ...OLD, id: "x" }, { ...OLD, name: 1 }, { ...OLD, origin: { kind: "new" } }, { ...OLD, revision: "1" }, { ...OLD, saved: "x" }, { ...OLD, version: 3 },
            { ...NEW, source: { kind: "ftp" } }, { ...NEW, source: { kind: "zip" } }, { ...NEW, source: { ...GITHUB, commit: 1 } }, { ...NEW, hasZip: undefined }]) {
            expect(readStored(bad, ID), JSON.stringify(bad)).toBeNull();
        }
    });

    it("one that is made new has no copy until it is saved, and a zip only when jZed has written one", async () => {
        const made = await store.createNamed([file("README.md")], "Notes");
        expect(made).toMatchObject({ name: "Notes", source: { kind: "new" }, hasZip: false, revision: 0, saved: null });
        expect(isChanged(made)).toBe(true);
        const { hash, revision } = await store.makeZip(made.id);
        // The same contents, though no zip is known
        expect(holdsContents(made, hash)).toBe(true);
        const downloaded = await store.recordSaved(made.id, { hash, revision }, false);
        expect([isChanged(downloaded), downloaded.hasZip]).toEqual([false, false]);
        expect((await store.recordSaved(made.id, { hash, revision }, true)).hasZip).toBe(true);
        expect((await store.recordSaved(made.id, { hash, revision }, false)).hasZip).toBe(true);
        expect(holdsContents(await store.markChanged(made.id), hash)).toBe(false);
    });

    it("a failure leaves nothing, also if the browser holds a file for a moment longer", async () => {
        Object.assign(storage.power, { writes: 1, error: "QuotaExceededError" });
        const folder = await storage.getDirectoryHandle("zip-projects");
        const remove = folder.removeEntry.bind(folder);
        let refused = 0;
        folder.removeEntry = async (...values: Parameters<typeof remove>) => {
            if (++refused < 3) {
                throw new DOMException("held", "NoModificationAllowedError");
            }
            return remove(...values);
        };
        await expect(store.createNamed([file("a"), file("b"), file("c")], "Notes")).rejects.toMatchObject({ code: "storage-full" });
        expect(refused).toBe(3);
        expect(folder.entries.size).toBe(0);
    });

    it("two tabs cannot give one name to two projects", async () => {
        await store.unpack(zipOf({ name: "a" }), "site.zip");
        const other = await open();
        const results = await Promise.allSettled([store.createNamed([file("a")], "Notes"), other.createNamed([file("a")], "notes"), store.createNamed([file("a")], "SITE.zip")]);
        expect(results.map(({ status }) => status)).toEqual(["fulfilled", "rejected", "rejected"]);
        expect(results[1]).toMatchObject({ reason: { code: "name", message: "There is a browser project with this name already." } });
        expect(await store.list()).toHaveLength(2);
    });
});

it.each([
    ["", "Give the project a name."], ["\u200b", "Give the project a name."],
    ["a".repeat(60), null], ["a".repeat(61), "This name is too long. It can have 60 characters."], ["\u{1f389}".repeat(60), null],
    ["a/b", "A name cannot have slashes in it."], ["a\\b", "A name cannot have slashes in it."],
    ["a\u0007b", "This name has characters in it that cannot be shown."], ["a\u202eb", "This name has characters in it that cannot be shown."],
    [".a", "A name cannot start with a dot."], ["a.b", null], ["Ünï côde 2", null],
    ["notes", "There is a browser project with this name already."], ["cafe\u0301", "There is a browser project with this name already."], ["notes 2", null]
])("the name %j", (name, problem) => {
    expect(projectNameError(name, ["Notes", "Caf\u00e9"])).toBe(problem);
});

it("the first file says what it is, and promises nothing that jZed cannot do", () => {
    const text = readmeText("Notes");
    expect(text).toMatch(/^# Notes\n/);
    for (const part of ["inside this browser", "Finder", "Explorer", "between visits", "clear this site's data", "another browser", "Download as Zip…", "Convert to Local Folder…"]) {
        expect(text).toContain(part);
    }
    expect(text).not.toMatch(/linux|git|npm|python|terminal/i);
});

describe("what the browser refuses in a real folder", () => {
    let disk: FakeStorage;
    let permission: PermissionState;
    let copied: Copied;
    let refusals: Refusals;
    /** What was to be created, each time */
    let tried: string[];
    const root = () => disk as unknown as FileSystemDirectoryHandle;

    /** Creating a name in `names` fails with the error behind it */
    function refuse(names: Record<string, string>, folder = disk, prefix = "") {
        const getFile = folder.getFileHandle.bind(folder);
        const getFolder = folder.getDirectoryHandle.bind(folder);
        const check = (name: string, options?: { create?: boolean }) => {
            if (options?.create) {
                tried.push(prefix + name);
                if (names[name]) {
                    throw new DOMException("not " + name, names[name]);
                }
            }
        };
        folder.getFileHandle = async (name, options) => (check(name, options), getFile(name, options));
        folder.getDirectoryHandle = async (name, options) => {
            check(name, options);
            const found = await getFolder(name, options) as FakeStorage;
            refuse(names, found, prefix + name + "/");
            return found;
        };
    }
    const copy = async (...paths: string[]) => {
        const files = paths.map((path) => file(path));
        refusals = new Refusals(root());
        copied = { files: 0, replaced: 0 };
        const { existing } = await lookInto(root(), files, refusals);
        await copyInto(root(), files, existing, refusals, copied, newProgress("copy"), checkOf(() => false));
    };
    beforeEach(() => {
        permission = "granted";
        tried = [];
        disk = Object.assign(new FakeStorage(), { queryPermission: async () => permission });
    });

    it("one file or folder: it is skipped, tried once, and the rest is copied", async () => {
        refuse({ "bad.txt": "SecurityError", secret: "SecurityError" });
        // This error is never about the permission
        permission = "prompt";
        await copy("a.txt", "bad.txt", "other.txt", "secret/a", "secret/b/c", "z.txt");
        expect(disk.paths()).toEqual(["a.txt", "other.txt", "z.txt"]);
        expect(copied).toEqual({ files: 3, replaced: 0 });
        expect(refusals.skipped).toEqual([
            { path: "bad.txt", files: null, why: "the browser refused it (not bad.txt)" },
            { path: "secret", files: 2, why: "the browser refused it (not secret)" }
        ]);
        expect(tried).toEqual(["a.txt", "bad.txt", "other.txt", "secret", "z.txt"]);
    });

    it("a file type: no other file of it is tried, in any spelling, but one without a type stands alone", async () => {
        refuse({ "a.pyc": "NotAllowedError", ".pyc": "NotAllowedError", run: "NotAllowedError" });
        await copy(".pyc", ".zshrc", "a.pyc", "a.pyc.txt", "lib/b.PYC", "lib/c.pyc", "run", "stop");
        const other = "not tried, as the browser had refused another .pyc file";
        expect(refusals.skipped.map(({ path, why }) => [path, why])).toEqual([
            [".pyc", "the browser refused it (not .pyc)"], ["a.pyc", "the browser refused it (not a.pyc)"], ["lib/b.PYC", other], ["lib/c.pyc", other],
            ["run", "the browser refused it (not run)"]
        ]);
        expect(tried).toEqual([".pyc", ".zshrc", "a.pyc", "a.pyc.txt", "run", "stop"]);
        expect(disk.paths()).toEqual([".zshrc", "a.pyc.txt", "stop"]);
    });

    it("SecurityError says nothing about other files of the type", async () => {
        refuse({ "a.x": "SecurityError" });
        await copy("a.x", "b.x");
        expect(disk.paths()).toEqual(["b.x"]);
    });

    it.each(["prompt", "denied"] as const)("NotAllowedError ends it when the permission is \"%s\"", async (state) => {
        refuse({ "b.txt": "NotAllowedError" });
        permission = state;
        await expect(copy("a.txt", "b.txt", "c.txt")).rejects.toThrow("b.txt could not be written (not b.txt).");
        expect(copied.files).toBe(1);
        expect(refusals.skipped).toEqual([]);
        expect(tried).toEqual(["a.txt", "b.txt"]);
    });

    it("other failures end it, whatever the permission", async () => {
        refuse({ "b.txt": "InvalidStateError" });
        await expect(copy("a.txt", "b.txt", "c.txt")).rejects.toThrow("b.txt could not be written");
        expect(refusals.skipped).toEqual([]);
        expect(tried).toEqual(["a.txt", "b.txt"]);
    });

    it("a refused write leaves no empty file, and a file that was there as it was", async () => {
        const mine = await disk.put("a.pyc", "mine");
        const real = disk.getFileHandle.bind(disk);
        disk.getFileHandle = async (name, options) => {
            const found = await real(name, options);
            return name === "c" ? found : Object.assign(found, { createWritable: () => Promise.reject(new DOMException("no", "NotAllowedError")) });
        };
        await copy("a.pyc", "b.sh", "c");
        expect(disk.paths()).toEqual(["a.pyc", "c"]);
        expect(mine.text).toBe("mine");
        expect(refusals.skipped.map(({ why }) => why)).toEqual(["the browser refused it (no); the file that was there is as it was", "the browser refused it (no)"]);
        expect(copied).toEqual({ files: 1, replaced: 0 });
    });

    it("what may not even be looked at is not tried", async () => {
        await disk.put("there", "");
        const real = disk.getFileHandle.bind(disk);
        disk.getFileHandle = async (name, options) => {
            if (name === "b") {
                tried.push(name);
                throw new DOMException("no", "SecurityError");
            }
            return real(name, options);
        };
        await copy("a", "b", "c");
        expect(tried).toEqual(["b"]);
        expect(disk.paths()).toEqual(["there", "a", "c"]);
        expect(refusals.skipped.map(({ path }) => path)).toEqual(["b"]);
    });
});
