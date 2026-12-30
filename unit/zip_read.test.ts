/** Reading zips: what programs make, and what an attacker makes */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { ContentsHash, contentsHash } from "../app/js/zip/contents_hash.ts";
import { ZipError } from "../app/js/zip/errors.ts";
import { MAX_FOLDERS } from "../app/js/zip/paths.ts";
import { openZip, type ZipLimits, type ZipSource } from "../app/js/zip/read.ts";
import { Sha256 } from "../app/js/zip/sha256.ts";
import { blob, zipBytes, zipOf } from "./support/zip_bytes.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(path.join(import.meta.dirname, "fixtures/zip", name)));
const contents = JSON.parse(readFileSync(path.join(import.meta.dirname, "fixtures/zip/contents.json"), "utf8")) as { hash: string; paths: string[] };

/** Opens and unpacks all: what went wrong, or the files */
async function readAll(zip: ZipSource, limits?: ZipLimits) {
    const files = await openZip(zip, limits);
    const found: Record<string, string> = {};
    for (const file of files) {
        found[file.path] = new TextDecoder().decode(await file.read());
    }
    return found;
}

const failure = (zip: ZipSource, limits?: ZipLimits) => readAll(zip, limits).then(
    () => "opened",
    (error: unknown) => error instanceof ZipError ? error.code : error
);
/** Refused by the list alone, before anything is unpacked */
const listFailure = (zip: ZipSource, limits?: ZipLimits) => openZip(zip, limits).then(
    () => "opened",
    (error: unknown) => error instanceof ZipError ? error.code : error
);

describe("the contents hash", () => {
    it.each(["infozip-folders.zip", "infozip-stored.zip", "python-deflated.zip", "python-stored-reversed.zip", "macos-like.zip", "fflate.zip"])(
        "of %s is the one that another program computed from the folder", async (name) => {
            const files = await openZip(blob(fixture(name)));
            expect(files.map((file) => file.path)).toEqual(contents.paths);
            expect(await contentsHash(files)).toBe(contents.hash);
            // In whatever order they come
            expect(await contentsHash([...files].reverse())).toBe(contents.hash);
        });

    it("tells apart a path and its content, one file and the next", async () => {
        const hash = async (files: Record<string, string>) => contentsHash(await openZip(
            zipOf(...Object.entries(files).map(([name, data]) => ({ name, data })))));
        const cases: Record<string, string>[] = [
            { a: "bc" }, { ab: "c" }, { abc: "" }, { a: "b", c: "" }, { a: "", b: "c" }, { A: "bc" }, {}
        ];
        const hashes = await Promise.all(cases.map(hash));
        expect(new Set(hashes).size).toBe(hashes.length);
        expect(hashes.at(-1)).toBe(createHash("sha256").digest("hex"));
    });

    it("is not taken of files out of order, or twice", () => {
        for (const next of ["a", "b"]) {
            const hash = new ContentsHash();
            hash.add("b", new Uint8Array());
            expect(() => hash.add(next, new Uint8Array())).toThrow("Out of order");
        }
    });
});

it("SHA-256 in pieces is SHA-256", () => {
    const data = Uint8Array.from({ length: 1000 }, (_, i) => i * 7);
    for (let length = 0; length < 200; length++) {
        expect(new Sha256().update(data.subarray(0, length)).digest()).toBe(createHash("sha256").update(data.subarray(0, length)).digest("hex"));
    }
    for (const step of [1, 63, 64, 65, 300]) {
        const hash = new Sha256();
        for (let at = 0; at < data.length; at += step) {
            hash.update(data.subarray(at, at + step));
        }
        expect(hash.digest()).toBe(createHash("sha256").update(data).digest("hex"));
    }
});

it("names of old zips are read in their code page, and marked ones as UTF-8 only", async () => {
    expect(await readAll(blob(fixture("dos-names.zip")))).toEqual({ "résumé ½.txt": "old" });
    expect(await listFailure(zipOf({ name: Uint8Array.of(0x72, 0x82), flags: 0x800 }))).toBe("path-encoding");
});

it("a stated kind of file or folder is accepted, and a file can be read twice", async () => {
    const files = await openZip(zipOf({ name: "d/", mode: 0o040755 }, { name: "d/f", data: "12345", mode: 0o100755 }), { files: 1, bytes: 5 });
    expect(files.map((file) => file.path)).toEqual(["d/f"]);
    for (let i = 0; i < 2; i++) {
        expect(new TextDecoder().decode(await files[0]!.read())).toBe("12345");
    }
});

describe("paths that are refused", () => {
    it.each([
        ["../x", "path-outside"],
        ["a/../../x", "path-outside"],
        ["./x", "path-outside"],
        ["a/..", "path-outside"],
        ["../", "path-outside"],
        ["/etc/x", "path-absolute"],
        ["C:\\x", "path-absolute"],
        ["C:/x", "path-absolute"],
        ["\\\\server\\x", "path-absolute"],
        ["..\\x", "path-backslash"],
        ["a\\b", "path-backslash"],
        ["a\0b", "path-control"],
        ["a\nb", "path-control"],
        ["a//b", "path-empty"],
        ["", "path-empty"],
        ["a//", "path-empty"],
        ["x".repeat(256), "path-long"],
        ["é".repeat(128), "path-long"],
        ["d/".repeat(512) + "x", "path-long"]
    ])("%j", async (name, code) => {
        expect(await listFailure(zipOf({ name: "good", data: "1" }, { name, data: "2" }))).toBe(code);
    });

    it("but not the longest that are allowed", async () => {
        const names = ["x".repeat(255), "é".repeat(127), "d/".repeat(511) + "xy", "..a", "a..", ".git", "a:b"];
        expect(Object.keys(await readAll(zipOf(...names.map((name) => ({ name })))))).toHaveLength(names.length);
    });

    it.each([
        [["a", "a"]],
        [["Read.me", "read.ME"]],
        [["\u00e9", "e\u0301"]],
        [["Src/a", "src/b"]],
        [["a", "a/b"]],
        [["a/b", "a"]],
        [["a/b", "A"]],
        [["a/", "a"]]
    ])("%j, which some computers take for the same", async (names) => {
        expect(await listFailure(zipOf(...names.map((name, i) => ({ name, data: String(i) }))))).toBe("same-name");
    });

    it("a message shows a hostile name on one line, cut off", async () => {
        const error = await openZip(zipOf({ name: "a\n\u202eb" + "\u{1f389}".repeat(200) })).catch((e: ZipError) => e) as ZipError;
        expect(error.message).toMatch(/^The zip contains .+ \(a\ufffd\ufffdb.+\u2026\)$/u);
        expect(error.message.length).toBeLessThan(350);
        expect(error.message).not.toMatch(/\p{Cs}/u);
    });
});

describe("entries that are refused", () => {
    it("links, as a program writes them and by their mode", async () => {
        expect(await listFailure(blob(fixture("link.zip")))).toBe("link");
        expect(await listFailure(zipOf({ name: "l/", mode: 0o120777 }))).toBe("link");
    });

    it.each([["a pipe", 0o010644], ["a device", 0o020644], ["a disk", 0o060644], ["a socket", 0o140644], ["a folder that is named as a file", 0o040755]])(
        "%s", async (_, mode) => expect(await listFailure(zipOf({ name: "x", mode }))).toBe("special-file"));

    it("encrypted ones", async () => {
        expect(await listFailure(blob(fixture("password.zip")))).toBe("encrypted");
        expect(await listFailure(zipOf({ name: "x", flags: 0x2000 }))).toBe("encrypted");
    });

    it("other compression, and Zip64", async () => {
        expect(await listFailure(blob(fixture("bzip2.zip")))).toBe("unsupported");
        expect(await listFailure(blob(fixture("zip64.zip")))).toBe("unsupported");
        expect(await listFailure(blob(zipBytes([{ name: "x" }], (end) => end.writeUInt16LE(1, 4))))).toBe("unsupported");
    });

    it("a zip in a zip is a file like any other", async () => {
        const inner = zipBytes([{ name: "../x", data: "1" }]);
        const [file] = await openZip(zipOf({ name: "inner.zip", data: inner }));
        expect(await file!.read()).toEqual(inner);
    });
});

describe("limits, from both sides", () => {
    it("files: folders and macOS's own files do not count", async () => {
        const three = [{ name: "a" }, { name: "b/" }, { name: "b/c" }, { name: "__MACOSX/a" }, { name: "d" }];
        expect(await listFailure(zipOf(...three), { files: 3, bytes: 0 })).toBe("opened");
        expect(await listFailure(zipOf(...three), { files: 2, bytes: 0 })).toBe("too-many-files");
    });

    it("the real limits", async () => {
        const files = Array.from({ length: 5001 }, (_, i) => ({ name: "f" + i }));
        expect(await listFailure(zipOf(...files.slice(1)))).toBe("opened");
        await expect(openZip(zipOf(...files))).rejects.toThrow("The zip contains more than 5,000 files, the most that jZed opens.");
    });

    it("bytes, of all files together", async () => {
        const zip = zipOf({ name: "a", data: "12345" }, { name: "b", data: "67890", stored: true });
        expect(await failure(zip, { files: 2, bytes: 10 })).toBe("opened");
        expect(await failure(zip, { files: 2, bytes: 9 })).toBe("too-large");
        expect(await failure(zip, { files: 2, bytes: 4 })).toBe("too-large");
    });

    it("folders", async () => {
        // Each file brings 500 folders
        const zip = (folders: number) => zipOf(
            ...Array.from({ length: folders / 500 }, (_, i) => ({ name: `${i}/` + "d/".repeat(499) + "f" })),
            ...Array.from({ length: folders % 500 }, (_, i) => ({ name: `e${i}/` })));
        expect(await listFailure(zip(MAX_FOLDERS))).toBe("opened");
        expect(await listFailure(zip(MAX_FOLDERS + 1))).toBe("too-many-folders");
    });

    it("the list itself", async () => {
        const huge = 65_000_000;
        const end = zipBytes([], (record) => record.writeUInt32LE(huge, 12));
        const slice = vi.fn((from: number) => new Blob([from === 0 ? new Uint8Array(4) : new Uint8Array([...new Uint8Array(65535), ...end])]));
        expect(await listFailure({ size: huge + end.length, slice } as unknown as ZipSource)).toBe("too-large");
        expect(slice).toHaveBeenCalledOnce();
    });
});

/** Counts what is read, to see that the rest is left alone */
function counted(data: Uint8Array<ArrayBuffer>) {
    const source = {
        size: data.length, read: 0,
        slice(from: number, to: number) {
            source.read += to - from;
            return new Blob([data.subarray(from, to)]);
        }
    };
    return source;
}

describe("bombs and lies", () => {
    const zeros = new Uint8Array(400_000_000);
    const packed = deflateRawSync(zeros, { level: 9 });

    it("a bomb is stopped at the limit, without reading the rest", async () => {
        const bomb = zipBytes([{ name: "bomb", packed, size: zeros.length }]);
        expect(bomb.length).toBeLessThan(400_000);
        await expect(readAll(blob(bomb))).rejects.toThrow("The zip unpacks to more than 200 MB, the most that jZed opens.");
        // The same with 20 MB more behind it, of which only the first pieces are read
        const long = Buffer.concat([packed.subarray(0, 300_000), new Uint8Array(20_000_000)]);
        const source = counted(zipBytes([{ name: "bomb", packed: long, size: zeros.length }]));
        expect(await failure(source as unknown as ZipSource)).toBe("too-large");
        expect(source.read).toBeLessThan(3_000_000);
    });

    it("a bomb that states a small size is stopped at that size", async () => {
        expect(await failure(zipOf({ name: "bomb", packed, size: 10 }))).toBe("wrong-size");
        expect(await failure(zipOf({ name: "x", data: "12345", stored: true, size: 4 }))).toBe("wrong-size");
    });

    it("a file that is smaller than stated is refused, also if it states more than the limit", async () => {
        expect(await failure(zipOf({ name: "x", data: "12345", size: 6 }))).toBe("wrong-size");
        expect(await failure(zipOf({ name: "x", data: "12345", size: 0xfffffffe }))).toBe("wrong-size");
    });

    it("two files cannot share the same data", async () => {
        expect(await failure(zipOf({ name: "a", data: "12345" }, { name: "b", data: "12345", localOffset: 0 }))).toBe("damaged");
    });

    it("junk after the end of the data does not keep the browser busy", async () => {
        const junk = Buffer.concat([deflateRawSync("x"), Buffer.alloc(3_000_000)]);
        const zip = counted(zipBytes([{ name: "x", data: "x", packed: junk }]));
        expect(await failure(zip as unknown as ZipSource)).toBe("damaged");
        expect(zip.read).toBeLessThan(1_500_000);
    });
});

describe("damage", () => {
    const good = zipBytes([{ name: "a", data: "hello hello hello hello" }, { name: "b", data: "b" }]);

    it("a file that is no zip, or not all of one", async () => {
        expect(await failure(new Blob(["This is text, and long enough for an end record"]))).toBe("not-a-zip");
        expect(await failure(new Blob([]))).toBe("not-a-zip");
        for (let length = 4; length < good.length; length++) {
            expect(await failure(blob(good.slice(0, length)))).toBe("truncated");
        }
        expect(await failure(blob(good))).toBe("opened");
    });

    it("no byte that is changed gives other contents", async () => {
        const before = await readAll(blob(good));
        for (let at = 0; at < good.length; at++) {
            const changed = good.slice();
            changed[at]! ^= 0x41;
            const files = await readAll(blob(changed)).catch((error: unknown) => {
                expect(error, "byte " + at).toBeInstanceOf(ZipError);
                return null;
            });
            if (files) {
                // A name in the list is not protected by a checksum, but then the two differ
                expect(files, "byte " + at).toEqual(before);
            }
        }
    });

    it.each([
        ["a wrong checksum", { crc: 1 }, "wrong-checksum"],
        ["another name before the data", { localName: "z" }, "damaged"],
        ["data that reaches into the list", { packedSize: 60 }, "damaged"],
        ["data that is nowhere", { localOffset: 0xfffffff0 }, "damaged"],
        ["data that cannot be decompressed", { packed: Uint8Array.of(7, 7, 7) }, "damaged"],
        ["data that ends early", { packed: deflateRawSync("12345").subarray(0, 4) }, "damaged"]
    ])("%s", async (_, lie, code) => {
        expect(await failure(zipOf({ name: "x", data: "12345", ...lie }))).toBe(code);
    });

    it("a list with another number of files than stated", async () => {
        expect(await failure(blob(zipBytes([{ name: "x" }], (end) => end.writeUInt16LE(2, 10))))).toBe("damaged");
        expect(await failure(blob(zipBytes([{ name: "x" }], (end) => end.writeUInt32LE(1, 16))))).toBe("damaged");
    });

    it("a list that is not where it is stated to be, or does not end where it should", async () => {
        const end = good.length - 22;
        const gap = new Uint8Array([...good.subarray(0, end), 0, 0, 0, 0, ...good.subarray(end)]);
        expect(await failure(blob(gap))).toBe("damaged");
        // The last entry of the list states a comment that is not there (46 bytes and the name "b")
        const longer = good.slice();
        longer[end - 47 + 32] = 5;
        expect(await failure(blob(longer))).toBe("damaged");
    });

    it("a file that cannot be read any more", async () => {
        const gone = { size: 100, slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException("", "NotReadableError")) }) };
        expect(await failure(gone as unknown as ZipSource)).toBe("unreadable");
    });
});
