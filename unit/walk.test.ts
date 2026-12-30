/** Listing a folder */
import { expect, test } from "vitest";
import { walk } from "../app/js/fs/walk.ts";
import { FakeDirectory } from "./fake_fs";

async function tree(paths: string[]) {
    const root = new FakeDirectory();
    for (const path of paths) {
        await root.put(path, "");
    }
    return root;
}

test("skips version control, dependencies and temporary files", async () => {
    const root = await tree(["/a", "/.git/HEAD", "/node_modules/x/y", "/sub/node_modules/z", "/sub/b", "/a.crswap", "/.env"]);
    expect((await walk(root)).files).toEqual(["/a", "/.env", "/sub/b"]);
});

test("stops at the file limit, keeping the nearest files", async () => {
    const root = await tree(["/d/e/deep", "/d/x", "/a", "/b"]);
    expect(await walk(root, { maxFiles: 3 })).toMatchObject({ files: ["/a", "/b", "/d/x"], truncated: true });
    expect(await walk(root, { maxFiles: 4 })).toMatchObject({ truncated: false });
});

test("stops after looking at too many entries, even if none are files", async () => {
    const root = new FakeDirectory();
    for (let i = 0; i < 20; i++) {
        await root.getDirectoryHandle("d" + i, { create: true });
    }
    expect((await walk(root, { maxEntries: 10 })).truncated).toBe(true);
});

test("a directory that cannot be read is left out; the folder itself is not", async () => {
    const root = await tree(["/a", "/d/b"]);
    (await root.getDirectoryHandle("d")).gone = true;
    expect(await walk(root)).toMatchObject({ files: ["/a"], unreadable: ["/d/"] });
    root.gone = true;
    await expect(walk(root)).rejects.toMatchObject({ name: "NotFoundError" });
});
