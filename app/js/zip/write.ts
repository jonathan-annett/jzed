/** Making a zip from files. The same files always give the same bytes. */
import { Zip, ZipDeflate } from "fflate";
import { ContentsHash } from "./contents_hash.ts";
import { ZipError } from "./errors.ts";
import { isLeftOut, PathCheck, sortFiles, type ProjectFile } from "./paths.ts";

/** Most files that a zip can list without Zip64, which `openZip` does not read */
export const MAX_ZIP_FILES = 0xfffe;
/** Most bytes before compression, with room for the zip's own data below 4 GB */
export const MAX_ZIP_BYTES = 4_000_000_000;

/** Unix, and an ordinary file that its owner can write and all can read */
const UNIX = 3;
const ORDINARY_FILE = 0o100644 * 2 ** 16;

/** Large files are packed in pieces of this size, and the page can do something else in between */
const PIECE = 2_000_000;

export interface MadeZip {
    readonly zip: Blob;
    /** The contents hash of what is in it */
    readonly hash: string;
    readonly files: number;
    /** Of all files, unpacked */
    readonly bytes: number;
}

const CENTRAL_HEADER = 0x02014b50;
const END = 0x06054b50;
const DESCRIPTOR = 0x08074b50;
const DESCRIPTOR_SIZE = 16;
/** In an entry's flags: checksum and sizes are not in the header, but follow the data */
const SIZES_FOLLOW = 8;

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function expectAt(view: DataView, at: number, signature: number): void {
    if (view.getUint32(at, true) !== signature) {
        throw new Error("fflate wrote a zip in another form than expected");
    }
}

/**
 * fflate streams: it writes a file's header first, without checksum and sizes, and
 * puts these behind the data. But it does not say so in the list at the end of the
 * zip, and Info-ZIP's `zip` warns of every file for which the two differ. Here the
 * header is still in memory when the file is done, so it gets what belongs in it.
 *
 * `parts` ends with all of one file, whose header is at `first`
 */
function completeHeader(parts: Uint8Array[], first: number): void {
    const descriptor = viewOf(parts.pop()!);
    const header = viewOf(parts[first]!);
    expectAt(descriptor, 0, DESCRIPTOR);
    if (descriptor.byteLength !== DESCRIPTOR_SIZE) {
        throw new Error("fflate wrote a zip in another form than expected");
    }
    header.setUint16(6, header.getUint16(6, true) & ~SIZES_FOLLOW, true);
    // The checksum, the packed and the unpacked size, in this order in both
    for (let at = 0; at < 12; at += 4) {
        header.setUint32(14 + at, descriptor.getUint32(4 + at, true), true);
    }
}

/** The list at the end of the zip says where each file is: nearer to the start, without what `completeHeader` took out */
function correctOffsets(list: Uint8Array, files: number): void {
    const view = viewOf(list);
    const moveBack = (at: number, by: number) => view.setUint32(at, view.getUint32(at, true) - by, true);
    let at = 0;
    for (let i = 0; i < files; i++) {
        expectAt(view, at, CENTRAL_HEADER);
        moveBack(at + 42, i * DESCRIPTOR_SIZE);
        at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    expectAt(view, at, END);
    moveBack(at + 16, files * DESCRIPTOR_SIZE);
}

/** Holds one file in memory at a time, and the zip. */
export async function writeZip(files: Iterable<ProjectFile>): Promise<MadeZip> {
    const sorted = sortFiles(files).filter((file) => !isLeftOut(file.path));
    if (sorted.length > MAX_ZIP_FILES) {
        throw new ZipError("cannot-write");
    }
    // Never a zip that openZip would refuse for its names
    const paths = new PathCheck();
    sorted.forEach((file) => paths.addFile(file.path));

    const parts: Uint8Array<ArrayBuffer>[] = [];
    const zip = new Zip((error, chunk) => {
        if (error) {
            throw error;
        }
        parts.push(chunk as Uint8Array<ArrayBuffer>);
    });
    const hash = new ContentsHash();
    let total = 0;
    for (const file of sorted) {
        const bytes = await file.read();
        if ((total += bytes.length) > MAX_ZIP_BYTES) {
            throw new ZipError("cannot-write");
        }
        hash.add(file.path, bytes);
        const entry = new ZipDeflate(file.path, { level: 6 });
        // A zip holds local time, so this is the same everywhere
        entry.mtime = new Date(1980, 0, 1);
        entry.os = UNIX;
        entry.attrs = ORDINARY_FILE;
        const first = parts.length;
        zip.add(entry);
        let at = 0;
        for (; at + PIECE < bytes.length; at += PIECE) {
            entry.push(bytes.subarray(at, at + PIECE));
            await new Promise((resolve) => setTimeout(resolve));
        }
        entry.push(bytes.subarray(at), true);
        completeHeader(parts, first);
    }
    zip.end();
    correctOffsets(parts.at(-1)!, sorted.length);
    return { zip: new Blob(parts, { type: "application/zip" }), hash: hash.digest(), files: sorted.length, bytes: total };
}
