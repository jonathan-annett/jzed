/** The files of a zip project on their way out: into a zip on the disk, or into a folder */
import { beforeEach, describe, expect, it } from "vitest";
import { copyFailure, copyInto, lookInto, Refusals, splitFiles, type Copied } from "../app/js/zip/copy_out.ts";
import { ZipError } from "../app/js/zip/errors.ts";
import type { ProjectFile } from "../app/js/zip/paths.ts";
import { Cancelled, checkOf, newProgress } from "../app/js/zip/progress.ts";
import { makingFailed, overLimits, zipFileName } from "../app/js/zip/save_dialog.ts";
import { writeZip } from "../app/js/zip/write.ts";
import { NotAsWritten, writeZipFile } from "../app/js/zip/write_file.ts";
import { openZip } from "../app/js/zip/read.ts";
import { FakeFile } from "./fake_fs";
import { FakeStorage } from "./support/fake_storage";

const file = (path: string, content = path): ProjectFile => ({ path, read: async () => new TextEncoder().encode(content) });
const never = () => false;

describe("what is copied", () => {
    it("leaves out version control data, however it is spelled, and names it", () => {
        const { files, leftOut } = splitFiles([".git/HEAD", ".git/hooks/x", "a/.GIT/config", "b/git~1/x", "c/.git", "d/.hg/hgrc", ".svn/x", ".jj/x", "e/.git./x",
            ".gitignore", ".github/x", ".docker/x", ".ssh/x", "git/x"].map((path) => file(path)));
        expect(files.map(({ path }) => path)).toEqual([".docker/x", ".github/x", ".gitignore", ".ssh/x", "git/x"]);
        expect(leftOut).toEqual([".git", ".jj", ".svn", "a/.GIT", "b/git~1", "c/.git", "d/.hg", "e/.git."]);
    });

    it("refuses names that would be one file on some disks, in words that fit", () => {
        let error: unknown;
        try {
            splitFiles([file("a/B"), file("a/b")]);
        } catch (caught) {
            error = caught;
        }
        expect(copyFailure(error)).toBe("The project contains names that are the same file on some computers. (a/b)");
        expect(makingFailed(error)).toBe("The zip would contain names that are the same file on some computers. (a/b)");
        expect(copyFailure(new ZipError("storage"))).toBe("The browser's private storage could not be used.");
    });
});

describe("copying into a folder", () => {
    let disk: FakeStorage;
    let copied: Copied;
    const root = () => disk as unknown as FileSystemDirectoryHandle;
    const files = [file("a.txt"), file("b/c.txt"), file("d.txt")];
    const look = () => lookInto(root(), files, new Refusals(root()));
    const copy = (mayReplace: string[] = [], cancelled = never) =>
        copyInto(root(), files, new Set(mayReplace), new Refusals(root()), copied = { files: 0, replaced: 0 }, newProgress("copy"), checkOf(cancelled));
    const text = async (path: string) => (await disk.put(path + ".unused", ""), path.split("/").reduce<any>((folder, part) => folder.entries.get(part), disk).text);
    beforeEach(() => {
        disk = new FakeStorage();
    });

    it("looks without writing", async () => {
        expect(await look()).toEqual({ empty: true, existing: new Set() });
        expect(disk.paths()).toEqual([]);
        await disk.put("b/other", "");
        expect(await look()).toEqual({ empty: false, existing: new Set() });
        await disk.put("b/c.txt", "mine");
        await disk.put("d.txt", "mine");
        expect((await look()).existing).toEqual(new Set(["b/c.txt", "d.txt"]));
        expect(disk.paths()).toEqual(["b/other", "b/c.txt", "d.txt"]);
    });

    it("refuses a file in the place of a folder, and the other way round", async () => {
        await disk.put("b", "a file");
        await expect(look()).rejects.toThrow("In that folder, a file has the name of a folder of the project, or the other way round (b).");
        disk = new FakeStorage();
        await disk.put("a.txt/x", "");
        await expect(look()).rejects.toThrow("(a.txt)");
    });

    it("copies all, and counts what it replaced", async () => {
        await disk.put("d.txt", "mine");
        await copy(["d.txt"]);
        expect(copied).toEqual({ files: 3, replaced: 1 });
        expect(await text("d.txt")).toBe("d.txt");
        expect(await text("b/c.txt")).toBe("b/c.txt");
    });

    it("does not replace a file that the user was not asked about", async () => {
        await disk.put("d.txt", "mine");
        await expect(copy()).rejects.toThrow("d.txt has appeared in the folder meanwhile. It was not overwritten.");
        expect(copied).toEqual({ files: 2, replaced: 0 });
        expect(await text("d.txt")).toBe("mine");
    });

    it("notices that the disk holds something else than was written", async () => {
        const target = await disk.put("a.txt", "");
        const createWritable = target.createWritable.bind(target);
        target.createWritable = async () => {
            const stream = await createWritable();
            return { ...stream, close: async () => (await stream.close(), target.set("b.txt")) };
        };
        await expect(copy(["a.txt"])).rejects.toThrow("What was read back from the folder is not what was written.");
        expect(copied.files).toBe(3);
    });

    it("a failed write leaves no empty file, and an old one as it was", async () => {
        await disk.put("a.txt", "mine");
        disk.power.error = "QuotaExceededError";
        disk.power.writes = 0;
        await expect(copy(["a.txt"])).rejects.toThrow("a.txt could not be written (QuotaExceededError).");
        expect(await disk.getFileHandle("a.txt").then((found) => found.text)).toBe("mine");
        disk.entries.clear();
        await expect(copy()).rejects.toThrow("a.txt could not be written");
        expect(disk.paths()).toEqual([]);
    });

    it("Cancel ends it at any file", async () => {
        let asked = 0;
        await copy([], () => ++asked < 0);
        // Before and after each file is read, and before each is read back
        expect(asked).toBe(3 * files.length);
        for (let at = 1; at <= asked; at++) {
            disk = new FakeStorage();
            let count = 0;
            await expect(copy([], () => ++count >= at)).rejects.toBeInstanceOf(Cancelled);
            expect(disk.paths()).toHaveLength(copied.files);
        }
    });
});

describe("writing the zip to a file", () => {
    const zip = new Blob(["new zip"]);
    const old = () => {
        const target = new FakeFile("site.zip");
        target.set("old zip");
        // As a browser: what is written adds up, and takes Blobs
        target.createWritable = async () => {
            let pending = "";
            return {
                write: async (data: Uint8Array) => {
                    if (target.failWrite) {
                        throw new DOMException("full", target.failWrite);
                    }
                    pending += await (data as unknown as Blob).text();
                    target.onWritten?.();
                },
                close: async () => target.set(pending),
                abort: async () => {}
            };
        };
        return target;
    };
    const write = (target: FakeFile, cancelled = never) => writeZipFile(target as unknown as FileSystemFileHandle, zip, cancelled);

    it("returns how the file is then", async () => {
        const target = old();
        expect(await write(target)).toEqual({ size: 7, modified: target.modified });
        expect(target.text).toBe("new zip");
    });

    it("a failure or Cancel leaves the old one", async () => {
        const target = old();
        target.failWrite = "QuotaExceededError";
        await expect(write(target)).rejects.toThrow("full");
        target.failWrite = null;
        let cancelled = false;
        target.onWritten = () => (cancelled = true);
        await expect(write(target, () => cancelled)).rejects.toBeInstanceOf(Cancelled);
        expect(target.text).toBe("old zip");
    });

    it("compares what is there with what was to be written", async () => {
        const target = old();
        const getFile = target.getFile.bind(target);
        for (const wrong of ["new zap", "new zi"]) {
            target.getFile = async () => (target.set(wrong), getFile());
            await expect(write(target)).rejects.toBeInstanceOf(NotAsWritten);
        }
    });
});

it("a project past the limits is said to be one that jZed will not open again", () => {
    expect(overLimits({ files: 5_000, bytes: 200_000_000 })).toBeNull();
    expect(overLimits({ files: 5_001, bytes: 1 })).toContain("5,001 files and 1 MB. jZed opens zips of up to 5,000 files and 200 MB, so jZed will not open this zip again.");
    expect(overLimits({ files: 1, bytes: 200_000_001 })).toContain("201 MB");
});

it("the name of the zip is one that a disk accepts", () => {
    for (const [name, expected] of [["site.zip", "site.zip"], ["Site.ZIP", "Site.zip"], ["../a/b:c?.zip", "_a_b_c_.zip"], ["", "project.zip"], [".zip", "project.zip"],
        ["a\u202egnp.zip", "a gnp.zip"], ["x".repeat(300), "x".repeat(100) + ".zip"]] as const) {
        expect(zipFileName(name), name).toBe(expected);
    }
});

it("a large file is packed in pieces, and is the same again", async () => {
    const bytes = new Uint8Array(5_000_001).map((_, i) => i * i >> 7);
    const made = await writeZip([{ path: "large", read: async () => bytes }]);
    expect(made).toMatchObject({ files: 1, bytes: bytes.length });
    const [again] = await openZip(made.zip);
    expect(Buffer.compare(await again!.read(), bytes)).toBe(0);
});
