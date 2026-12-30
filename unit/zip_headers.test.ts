/** What a zip made by jZed says of its files, in both places where a zip says it, and what `zip` and `unzip` say of the zip */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { openZip } from "../app/js/zip/read.ts";
import { writeZip } from "../app/js/zip/write.ts";

/** Hard to pack, and the same in every run */
function noise(length: number): Uint8Array<ArrayBuffer> {
    let state = 1;
    return Uint8Array.from({ length }, () => (state = Math.imul(state, 1103515245) + 12345 >>> 0) >>> 24);
}

const CONTENTS: Record<string, Uint8Array<ArrayBuffer>> = {
    ".git/config": new TextEncoder().encode("[core]\n"),
    "a.txt": new TextEncoder().encode("one\n"),
    "empty.txt": new Uint8Array(0),
    "lib/deep/two.js": new TextEncoder().encode("// two\n".repeat(50)),
    "lib/large.bin": noise(200_000),
    // More than one of the pieces in which large files are packed
    "lib/larger.bin": noise(2_500_000),
    "na\u00efve \u{1f389}.txt": new TextEncoder().encode("caf\u00e9\n")
};
const NAMES = Object.keys(CONTENTS);

let zip: Blob;
let bytes: Buffer;
beforeAll(async () => {
    ({ zip } = await writeZip(NAMES.map((name) => ({ path: name, read: async () => CONTENTS[name]! }))));
    bytes = Buffer.from(await zip.arrayBuffer());
});

/** Version, flags, method, time, checksum, sizes and the length of the name stand in the same order in both headers */
const common = (at: number) => ({
    flags: bytes.readUInt16LE(at + 2),
    method: bytes.readUInt16LE(at + 4),
    crc: bytes.readUInt32LE(at + 10),
    packed: bytes.readUInt32LE(at + 14),
    size: bytes.readUInt32LE(at + 18),
    nameLength: bytes.readUInt16LE(at + 22)
});

describe("the headers of a zip that jZed makes", () => {
    it("say the same in front of each file and in the list, and it is true", () => {
        const end = bytes.length - 22;
        expect(bytes.toString("latin1", end, end + 4)).toBe("PK\x05\x06");
        expect(bytes.readUInt16LE(end + 10)).toBe(NAMES.length);
        let at = bytes.readUInt32LE(end + 16);
        expect(at + bytes.readUInt32LE(end + 12)).toBe(end);
        const list = at;
        const names: string[] = [];
        // Nothing lies between the files, nor between the last one and the list
        let next = 0;
        while (at < end) {
            expect(bytes.toString("latin1", at, at + 4)).toBe("PK\x01\x02");
            const listed = common(at + 6);
            const name = bytes.toString("utf8", at + 46, at + 46 + listed.nameLength);
            const local = bytes.readUInt32LE(at + 42);
            expect(local, name).toBe(next);
            expect(bytes.toString("latin1", local, local + 4), name).toBe("PK\x03\x04");
            expect(common(local + 4), name).toEqual(listed);
            expect(bytes.toString("utf8", local + 30, local + 30 + listed.nameLength)).toBe(name);
            const data = local + 30 + listed.nameLength + bytes.readUInt16LE(local + 28);
            next = data + listed.packed;
            const content = CONTENTS[name]!;
            expect(listed, name).toMatchObject({ method: 8, crc: crc32(content), size: content.length });
            expect(inflateRawSync(bytes.subarray(data, next)).equals(content), name).toBe(true);
            names.push(name);
            at += 46 + listed.nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
        }
        expect(next).toBe(list);
        expect(names.sort()).toEqual([...NAMES].sort());
    });

    it("are read by jZed", async () => {
        const files = await openZip(zip);
        expect(files.map((file) => file.path).sort()).toEqual([...NAMES].sort());
        for (const file of files) {
            expect(Buffer.from(await file.read()).equals(CONTENTS[file.path]!), file.path).toBe(true);
        }
    });

    it("are right in a zip without files", async () => {
        const empty = await writeZip([]);
        expect(empty.zip.size).toBe(22);
        expect(await openZip(empty.zip)).toEqual([]);
    });
});

const missing = ["zip", "unzip"].filter((name) => spawnSync(name, ["-v"]).error);

describe.skipIf(missing.length > 0)(`the commands zip and unzip${missing.length ? ` (not on this machine: ${missing.join(", ")})` : ""}`, () => {
    it("find no fault, and zip changes the zip without a warning", () => {
        const folder = mkdtempSync(path.join(tmpdir(), "jzed-zip-"));
        try {
            const run = (command: string, ...args: string[]) => {
                const { status, stdout, stderr } = spawnSync(command, args, { cwd: folder, encoding: "utf8", env: { ...process.env, LC_ALL: "C.UTF-8" } });
                const said = stdout + stderr;
                expect(said).not.toMatch(/warning/i);
                expect(status, said).toBe(0);
                return said;
            };
            writeFileSync(path.join(folder, "made.zip"), bytes);
            expect(run("unzip", "-t", "made.zip")).toContain("No errors detected");
            writeFileSync(path.join(folder, "new.txt"), "new\n");
            writeFileSync(path.join(folder, "a.txt"), "changed\n");
            expect(run("zip", "made.zip", "new.txt")).toContain("adding: new.txt");
            // As in the hand test: a file that is in the zip already
            expect(run("zip", "made.zip", "a.txt")).toContain("updating: a.txt");
            expect(run("unzip", "-t", "made.zip")).toContain("No errors detected");
            expect(execFileSync("unzip", ["-p", "made.zip", "a.txt"], { cwd: folder, encoding: "utf8" })).toBe("changed\n");
        } finally {
            rmSync(folder, { recursive: true });
        }
    });
});
