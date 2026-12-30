/** Zip projects as a kind of project: the address, what may be done with one, and unpacking with a way out */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, FakeStorage } from "./support/fake_storage";
import { zipOf } from "./support/zip_bytes";

const values = new Map<string, string>();
let storage = new FakeStorage();
Object.assign(globalThis, {
    location: { search: "", origin: "http://localhost" },
    localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key)
    }
});
vi.stubGlobal("navigator", { storage: { getDirectory: async () => storage }, locks: new FakeLocks() });

const { markZipsKept, zipMarker, browserProjectGone, browserProjectId, zipsKept } = await import("../app/js/fs/zip_address.ts");
const { canBeTrusted, isProjectTrusted, setProjectTrusted } = await import("../app/js/lib/project_trust.js");
const { isServable } = await import("../app/js/serve/target.ts");
const { default: fsPicker } = await import("../app/js/fs_picker.js");
const { isShareable, shareRefusal } = await import("../app/js/fs/session_host_rules.ts");
const { droppedZip } = await import("../app/js/fs/zip_choose.ts");

const ID = "0b0e1c5a-1234-4abc-8def-000000000001";
const ADDRESSES = ["browser:" + ID, "zip:" + ID];
const ADDRESS = ADDRESSES[0]!;
let module: typeof import("../app/js/zip/open_dialog.ts");
let projects: typeof import("../app/js/zip/project.ts");

beforeEach(async () => {
    values.clear();
    storage = new FakeStorage();
    // The store is opened once for each page
    vi.resetModules();
    module = await import("../app/js/zip/open_dialog.ts");
    projects = await import("../app/js/zip/project.ts");
});

it("an address is the scheme and the id of the store, nothing else", async () => {
    for (const url of ADDRESSES) {
        expect(browserProjectId(url)).toBe(ID);
        expect(await fsPicker(url)).toMatchObject({ packagePath: "./fs/zip", url });
    }
    for (const url of ["zip:", "zip:a", "browser:", "browser:a", "zip:browser:" + ID, " " + ADDRESS, ADDRESS + "/x", ADDRESS.toUpperCase(), "zip:../" + ID, "zip://" + ID, "local:" + ID]) {
        expect(browserProjectId(url), url).toBeNull();
    }
    await expect(fsPicker("zip:a")).rejects.toThrow("Not supported");
});

it.each(ADDRESSES)("%s is trusted only by the user, can be served, and cannot be shared", (ADDRESS) => {
    expect(isProjectTrusted(ADDRESS)).toBe(false);
    expect(canBeTrusted(ADDRESS)).toBe(true);
    setProjectTrusted(ADDRESS, true);
    expect(isProjectTrusted(ADDRESS)).toBe(true);
    expect(isProjectTrusted("zip:0b0e1c5a-1234-4abc-8def-000000000002")).toBe(false);
    expect(isServable(ADDRESS)).toBe(true);
    expect(isServable("zip:")).toBe(false);
    expect(isServable("browser:")).toBe(false);
    expect(isShareable(ADDRESS)).toBe(false);
    expect(shareRefusal(ADDRESS)).toContain("Browser projects cannot be shared");
});

it.each(ADDRESSES)("%s counts as removed when its marker is gone, and only a browser project does", (ADDRESS) => {
    expect(browserProjectGone(ADDRESS)).toBe(true);
    values.set(zipMarker(ID), "seen");
    expect(browserProjectGone(ADDRESS)).toBe(false);
    expect(browserProjectGone("local:a")).toBe(false);
    expect(zipsKept()).toBe(false);
    markZipsKept(true);
    expect(zipsKept()).toBe(true);
});

describe("unpacking", () => {
    const fresh = () => ({ phase: "read" as const, files: 0, bytes: 0, total: 0 });
    const zip = (name: string, ...entries: Parameters<typeof zipOf>) => ({ file: new File([zipOf(...entries)], name), handle: null });
    const site = () => zip("site.zip", { name: "a.txt", data: "one" }, { name: "b/c.txt", data: "three" });
    const never = () => false;

    it("counts files and bytes, and marks the project", async () => {
        const progress = fresh();
        const { record, known } = await module.unpackZip(site(), progress, never);
        expect([known, record.name, progress]).toEqual([false, "site.zip", { phase: "unpack", files: 2, bytes: 8, total: 2 }]);
        expect(zipsKept()).toBe(true);
        expect(values.get(zipMarker(record.id))).toBe("unpacked");
        expect(module.describeProgress({ phase: "unpack", files: 1234, bytes: 56_000_000, total: 5000 })).toBe("Unpacking: 1,234 of 5,000 files, 56.0 MB");
    });

    it("finds the project of a zip with the same contents, under any name", async () => {
        const first = await module.unpackZip(site(), fresh(), never);
        const files = storage.paths();
        const again = await module.unpackZip(zip("copy.zip", { name: "b/c.txt", data: "three", stored: true }, { name: "a.txt", data: "one" }), fresh(), never);
        expect(again).toEqual({ record: first.record, known: true, differs: false });
        expect(storage.paths()).toEqual(files);
        expect((await module.unpackZip(zip("site.zip", { name: "a.txt", data: "two" }), fresh(), never)).known).toBe(false);
    });

    it("Cancel leaves nothing, whenever it comes", async () => {
        // Asked before the first file, around each file, and at the end
        let asked = 0;
        await module.unpackZip(site(), fresh(), () => void asked++ as unknown as boolean);
        expect(asked).toBeGreaterThanOrEqual(6);
        await projects.projectStore().then(async (store) => store.delete((await store.list())[0]!.id));
        values.clear();
        for (let at = 1; at <= asked; at++) {
            let count = 0;
            await expect(module.unpackZip(site(), fresh(), () => ++count >= at), `cancelled at question ${at}`).rejects.toBeInstanceOf(module.Cancelled);
            expect(storage.paths()).toEqual([]);
            expect(await (await projects.projectStore()).isEmpty()).toBe(true);
            expect([...values.keys()]).toEqual([]);
        }
    });

    it("a refused zip leaves nothing, and what was there stays", async () => {
        const bad = () => zip("bad.zip", { name: "a.txt", data: "one" }, { name: "b.txt", data: "two", crc: 1 });
        await expect(module.unpackZip(bad(), fresh(), never)).rejects.toMatchObject({ code: "wrong-checksum" });
        expect(storage.paths()).toEqual([]);
        expect(zipsKept()).toBe(false);
        await module.unpackZip(site(), fresh(), never);
        const files = storage.paths();
        await expect(module.unpackZip(bad(), fresh(), never)).rejects.toMatchObject({ code: "wrong-checksum" });
        expect(storage.paths()).toEqual(files);
        expect(zipsKept()).toBe(true);
    });
});

describe("the recent projects", () => {
    const recent = () => JSON.parse(values.get("recentProjects") ?? "[]") as { url: string }[];
    let history: { pushProject(name: string, url: string): void };

    beforeEach(async () => {
        vi.useFakeTimers();
        const config = { whenLoaded: async () => {}, getPreference: () => 2 };
        // As the page has them; localStorage is used there by property
        vi.stubGlobal("zed", { getService: () => config });
        vi.stubGlobal("window", globalThis);
        vi.stubGlobal("_", {
            findWhere: (list: { url: string }[], { url }: { url: string }) => list.find((one) => one.url === url)
        });
        Object.defineProperty(localStorage, "recentProjects", {
            configurable: true, get: () => values.get("recentProjects"), set: (value: string) => values.set("recentProjects", value)
        });
        history = (await import("../app/js/history.web.js")).default() as unknown as typeof history;
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it.each(ADDRESSES)("%s does not drop off the list, as its files would be out of sight", async (ADDRESS) => {
        values.set(zipMarker(ID), "seen");
        for (const url of [ADDRESS, "scratch:", "manual:", "config:"]) {
            history.pushProject(url, url);
            await vi.advanceTimersByTimeAsync(600);
        }
        expect(recent().map(({ url }) => url)).toEqual(["config:", "manual:", ADDRESS]);
    });

    it("one that was removed meanwhile is not added again", async () => {
        history.pushProject("site.zip", ADDRESS);
        await vi.advanceTimersByTimeAsync(600);
        expect(recent()).toEqual([]);
    });
});

it("an editor whose project was removed in another tab writes nothing back", async () => {
    const file = new File([zipOf({ name: "a.txt", data: "one" })], "site.zip");
    const { record } = await module.unpackZip({ file, handle: null }, { phase: "read", files: 0, bytes: 0, total: 0 }, () => false);
    const { fs } = await projects.openStoredProject(record.id);
    await fs.writeChecked("/a.txt", "two", "one");
    // Before the write, and after it
    expect(projects.openedProject()!.record.revision).toBe(2);
    const store = await projects.projectStore();
    expect((await store.get(record.id)).revision).toBe(2);
    await store.delete(record.id);
    values.delete(zipMarker(record.id));
    // Would need IndexedDB, which is not here
    await fs.writeFile("/.zedstate", "{}");
    await expect(fs.writeChecked("/a.txt", "three", "two")).rejects.toMatchObject({ name: expect.any(String) });
    expect(storage.paths()).toEqual([]);
});

it("nothing but a single zip file is taken from a drop", () => {
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => storage }, locks: new FakeLocks() });
    vi.stubGlobal("FileSystemFileHandle", class { createWritable() {} });
    const item = (name: string, isDirectory = false) => ({ kind: "file", getAsFile: () => new File([], name), webkitGetAsEntry: () => ({ isDirectory }) });
    const drop = (...items: object[]) => droppedZip({ items } as unknown as DataTransfer);
    expect(drop(item("a.txt"))).toBeNull();
    expect(drop(item("azip"))).toBeNull();
    expect(drop(item("folder.zip", true))).toBeNull();
    expect(drop(item("a.zip"), item("b.zip"))).toBeNull();
    expect(drop({ kind: "string", getAsFile: () => null })).toBeNull();
    expect(drop()).toBeNull();
    // Nothing is opened yet
    expect(drop(item("A.ZIP"))).toMatchObject({ name: "A.ZIP" });
    expect(storage.paths()).toEqual([]);
});
