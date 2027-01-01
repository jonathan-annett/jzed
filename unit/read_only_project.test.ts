/** A browser project that the user has made read only: what its record says, and what its file system refuses */
import { beforeEach, describe, expect, it } from "vitest";
import { FsError } from "../app/js/fs/fs_error.ts";
import { LocalFs } from "../app/js/fs/local.ts";
import { READ_ONLY, ZipError } from "../app/js/zip/errors.ts";
import type { ProjectFile } from "../app/js/zip/paths.ts";
import { isChanged, isReadOnly, ProjectStore, readStored, toStored, type ProjectRecord } from "../app/js/zip/store.ts";
import { FakeLocks, FakeStorage } from "./support/fake_storage";

const file = (path: string, content = path): ProjectFile => ({ path, read: async () => new TextEncoder().encode(content) });

let storage: FakeStorage;
let store: ProjectStore;
const open = () => ProjectStore.open(storage as unknown as FileSystemDirectoryHandle, new FakeLocks());

beforeEach(async () => {
    storage = new FakeStorage();
    store = await open();
});

async function written(id: string): Promise<Record<string, unknown>> {
    const project = await (await storage.getDirectoryHandle("zip-projects")).getDirectoryHandle(id);
    return JSON.parse(await (await (await project.getFileHandle("project.json")).getFile()).text()) as Record<string, unknown>;
}

describe("the record", () => {
    it("a project is not read only unless its record says so, and the sentence is one plain one", async () => {
        const made = await store.create([file("a.txt")], "site", { kind: "new" });
        expect(isReadOnly(made)).toBe(false);
        expect(await written(made.id)).not.toHaveProperty("readOnly");
        expect(READ_ONLY).toBe("This project is read only. Switch it off in the project's sign to change files.");
        expect(new ZipError("read-only").message).toBe(READ_ONLY);
    });

    it("only exactly true counts: a record with anything else there is of a project that can be changed", () => {
        const base = { version: 2, id: "0b0e1c5a-1234-4abc-8def-000000000001", name: "a", source: { kind: "new" }, hasZip: false,
            hashOpened: "0", hashSaved: null, revision: 0, savedRevision: -1, opened: 1, changed: null, saved: null };
        expect(isReadOnly(readStored(base, base.id)!)).toBe(false);
        expect(isReadOnly(readStored({ ...base, readOnly: true }, base.id)!)).toBe(true);
        for (const other of [false, "true", 1, null, {}, "yes"]) {
            expect(isReadOnly(readStored({ ...base, readOnly: other }, base.id)!), String(other)).toBe(false);
        }
    });

    it("is switched on and off, is kept, and is told to another tab that reads the record", async () => {
        const { id } = await store.create([file("a.txt")], "site", { kind: "new" });
        const on = await store.setReadOnly(id, true);
        expect(isReadOnly(on)).toBe(true);
        expect(await written(id)).toMatchObject({ readOnly: true });
        // Another tab, and the next start
        expect(isReadOnly(await (await open()).get(id))).toBe(true);
        expect((await store.list()).map(isReadOnly)).toEqual([true]);
        const off = await store.setReadOnly(id, false);
        expect(isReadOnly(off)).toBe(false);
        expect(await written(id)).not.toHaveProperty("readOnly");
        expect(isReadOnly(await (await open()).get(id))).toBe(false);
        // Neither is a change of the files
        expect(off.revision).toBe(0);
        expect(off.changed).toBeNull();
    });

    it("can be read only from the start, as a repository that is opened for reading is", async () => {
        const made = await store.create([file("a.txt")], "repo", { kind: "github", owner: "o", repo: "repo", ref: "", commit: "c" }, null, true, true);
        expect(isReadOnly(made)).toBe(true);
        expect(await written(made.id)).toMatchObject({ readOnly: true });
    });

    it("a project of the first version keeps the form that that version reads, with the field beside it", async () => {
        const id = "0b0e1c5a-1234-4abc-8def-000000000001";
        await storage.put(`zip-projects/${id}/files/a.txt`, "a");
        await storage.put(`zip-projects/${id}/project.json`, JSON.stringify({
            version: 1, id, name: "site.zip", origin: { kind: "file" }, hashOpened: "0", hashSaved: null,
            revision: 0, savedRevision: 0, opened: 1000, changed: null, saved: null
        }));
        const on = await store.setReadOnly(id, true);
        expect(on).toMatchObject({ version: 1, readOnly: true, source: { kind: "zip" } });
        expect(await written(id)).toMatchObject({ version: 1, origin: { kind: "file" }, readOnly: true });
        expect(await written(id)).not.toHaveProperty("source");
        expect(toStored(await store.setReadOnly(id, false))).not.toHaveProperty("readOnly");
    });

    it("no change is noted while it is read only, and the record of a zip made of it is still written", async () => {
        const { id } = await store.create([file("a.txt")], "site", { kind: "new" });
        await store.setReadOnly(id, true);
        await expect(store.markChanged(id)).rejects.toMatchObject({ name: "ZipError", code: "read-only", message: READ_ONLY });
        expect((await store.get(id)).revision).toBe(0);
        // Download as Zip: reads the files, and writes down that the user has them
        const made = await store.makeZip(id);
        const saved = await store.recordSaved(id, made, false);
        expect(isChanged(saved)).toBe(false);
        expect(isReadOnly(saved)).toBe(true);
        await store.setReadOnly(id, false);
        expect((await store.markChanged(id)).revision).toBe(1);
    });

    it("a read-only project is removed like any other", async () => {
        const { id } = await store.create([file("a.txt")], "site", { kind: "new" });
        await store.setReadOnly(id, true);
        await store.delete(id);
        expect(await store.list()).toEqual([]);
        expect(await store.isEmpty()).toBe(true);
    });
});

describe("the file system of a read-only project", () => {
    /** As `openStoredProject` puts the two together (app/js/zip/project.ts) */
    async function project(files: Record<string, string>) {
        let record: ProjectRecord = await store.create(Object.entries(files).map(([path, content]) => file(path, content)), "site", { kind: "new" });
        const { id } = record;
        let state: string | undefined;
        /** `stale`: this tab has not heard of what another one did */
        const tab = { stale: false };
        const fs = new LocalFs(await store.folder(id), {
            state: { read: async () => state, write: async (json) => void (state = json) },
            readOnly: () => !tab.stale && isReadOnly(record) ? READ_ONLY : null,
            async changing() {
                try {
                    record = await store.markChanged(id);
                } catch (error) {
                    if (error instanceof ZipError && error.code === "read-only") {
                        throw new FsError("read-only", "/", READ_ONLY, { cause: error });
                    }
                    throw error;
                }
            }
        });
        const set = async (on: boolean) => void (record = await store.setReadOnly(id, on));
        const onDisk = async () => Object.fromEntries(await Promise.all((await store.files(id)).map(async (entry) =>
            [entry.path, new TextDecoder().decode(await entry.read())] as const)));
        return { fs, id, set, tab, onDisk, state: () => state, revision: async () => (await store.get(id)).revision };
    }
    const refused = expect.objectContaining({ name: "FsError", code: "read-only", message: READ_ONLY });

    it("refuses every call that writes, with the sentence, and leaves the files and the count of changes as they were", async () => {
        const { fs, set, onDisk, revision } = await project({ "a.txt": "one", "dir/b.txt": "two" });
        // Read while it could still be changed: nothing but the switch stands in the way of a write
        expect(await fs.readFile("/a.txt")).toBe("one");
        await set(true);
        const calls: [string, () => Promise<unknown>][] = [
            ["writeFile over a file", () => fs.writeFile("/a.txt", "changed")],
            ["writeFile of a new file", () => fs.writeFile("/new.txt", "new")],
            ["writeFile of bytes", () => fs.writeFile("/bin", "\x00\x01", true)],
            ["writeFile in a new folder", () => fs.writeFile("/made/new.txt", "new")],
            ["writeChecked over a file", () => fs.writeChecked("/a.txt", "changed", "one")],
            ["writeChecked of a new file", () => fs.writeChecked("/new.txt", "new", undefined)],
            ["writeBytes", () => fs.writeBytes("/a.txt", new TextEncoder().encode("changed"))],
            ["writeBytes if absent", () => fs.writeBytes("/new.txt", new TextEncoder().encode("new"), { ifAbsent: true })],
            ["deleteFile", () => fs.deleteFile("/a.txt")],
            ["deleteFile of what is not there", () => fs.deleteFile("/nothing.txt")],
            ["rename", () => fs.rename("/a.txt", "/c.txt")],
            ["rename over another", () => fs.rename("/a.txt", "/dir/b.txt", { overwrite: true })]
        ];
        for (const [name, call] of calls) {
            await expect(call(), name).rejects.toEqual(refused);
        }
        expect(await onDisk()).toEqual({ "a.txt": "one", "dir/b.txt": "two" });
        expect(await revision()).toBe(0);
    });

    it("even the text that a file already has is not written, so that nothing passes for saved", async () => {
        const { fs, set } = await project({ "a.txt": "one" });
        await fs.readFile("/a.txt");
        await set(true);
        await expect(fs.writeChecked("/a.txt", "one", "one")).rejects.toEqual(refused);
    });

    it("everything that reads still works", async () => {
        const { fs, set } = await project({ "a.txt": "one", "dir/b.txt": "two" });
        await set(true);
        expect(await fs.readFile("/a.txt")).toBe("one");
        expect(await fs.readFile("/dir/b.txt", true)).toBe("two");
        expect(new TextDecoder().decode(await fs.readBytes("/a.txt"))).toBe("one");
        expect(await (await fs.openFile("/a.txt")).text()).toBe("one");
        expect((await fs.listFiles()).sort()).toEqual(["/a.txt", "/dir/b.txt"]);
        expect(await fs.stat("/dir")).toMatchObject({ kind: "directory" });
        expect(await fs.stat("/a.txt")).toMatchObject({ kind: "file", size: 3 });
        expect(typeof await fs.getCacheTag("/a.txt")).toBe("string");
        await expect(fs.readFile("/nothing.txt")).rejects.toBe(404);
    });

    it("the editor's own state is not a file of the project, and is still kept", async () => {
        const { fs, set, state, onDisk } = await project({ "a.txt": "one" });
        await set(true);
        await fs.writeFile("/.zedstate", "{\"open\":1}");
        expect(state()).toBe("{\"open\":1}");
        expect(await fs.readFile("/.zedstate")).toBe("{\"open\":1}");
        expect(await onDisk()).toEqual({ "a.txt": "one" });
    });

    it("switched off, it is written again; switched on again, it is refused again", async () => {
        const { fs, set, onDisk, revision } = await project({ "a.txt": "one" });
        await fs.readFile("/a.txt");
        await set(true);
        await expect(fs.writeChecked("/a.txt", "two", "one")).rejects.toEqual(refused);
        await set(false);
        await fs.writeChecked("/a.txt", "two", "one");
        await fs.writeFile("/new.txt", "new");
        await fs.rename("/new.txt", "/renamed.txt");
        expect(await onDisk()).toEqual({ "a.txt": "two", "renamed.txt": "new" });
        expect(await revision()).toBeGreaterThan(0);
        const before = await revision();
        await set(true);
        await expect(fs.writeChecked("/a.txt", "three", "two")).rejects.toEqual(refused);
        await expect(fs.deleteFile("/renamed.txt")).rejects.toEqual(refused);
        expect(await onDisk()).toEqual({ "a.txt": "two", "renamed.txt": "new" });
        expect(await revision()).toBe(before);
    });

    it("a tab that has not heard of the switch yet is refused by the store, before anything is written", async () => {
        const { fs, set, tab, onDisk, revision } = await project({ "a.txt": "one" });
        await fs.readFile("/a.txt");
        tab.stale = true;
        await set(true);
        await expect(fs.writeChecked("/a.txt", "two", "one")).rejects.toEqual(refused);
        await expect(fs.writeFile("/new.txt", "new")).rejects.toEqual(refused);
        await expect(fs.deleteFile("/a.txt")).rejects.toEqual(refused);
        expect(await onDisk()).toEqual({ "a.txt": "one" });
        expect(await revision()).toBe(0);
    });
});
