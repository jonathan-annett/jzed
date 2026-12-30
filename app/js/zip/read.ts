/**
 * Reading a zip that may come from anyone.
 *
 * The zip's list of files (its "central directory") is read here and not by
 * fflate, because fflate does not tell whether an entry is a link or encrypted,
 * checks no checksum, and puts all files in memory at once. fflate does the
 * decompression, in small steps, so that a file can be stopped at any point.
 *
 * Nothing is unpacked before every entry of the list has passed its checks.
 */
import { Inflate } from "fflate";
import { ZipError } from "./errors.ts";
import { isLeftOut, PathCheck, sortFiles, type ProjectFile } from "./paths.ts";

/** What is used of a `Blob` or `File`. It is read in pieces, never as a whole. */
export type ZipSource = Pick<Blob, "size" | "slice">;

export interface ZipLimits {
    /** Most files */
    readonly files: number;
    /** Most bytes of all files together, unpacked */
    readonly bytes: number;
}

export const ZIP_LIMITS: ZipLimits = { files: 5_000, bytes: 200_000_000 };

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const END_SIZE = 22;
/** Longest list that is read into memory: far more than 5,000 files need */
const MAX_LIST_BYTES = 64_000_000;

/** How much is read from the file at a time */
const READ_SIZE = 1 << 20;
/** Compressed bytes given to fflate at a time. They can become 1,000 times as many. */
const INFLATE_STEP = 1 << 14;
/**
 * Compressed bytes that may give no output: two of the largest stored blocks.
 * More is junk, and fflate copies all of the junk again in every step.
 */
const MAX_SILENT = 1 << 17;

/** The upper half of ASCII in old zips, code page 437, which the zip format prescribes */
const CP437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
    "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

interface Entry {
    readonly path: string;
    readonly rawName: Uint8Array;
    readonly deflated: boolean;
    readonly crc: number;
    readonly packedSize: number;
    /** As the zip states it: not to be believed */
    readonly statedSize: number;
    readonly headerOffset: number;
    /** Where the data of all entries ends */
    readonly dataEnd: number;
}

const CRC_TABLE = Int32Array.from({ length: 256 }, (_, n) => {
    for (let bit = 0; bit < 8; bit++) {
        n = n & 1 ? n >>> 1 ^ 0xedb88320 : n >>> 1;
    }
    return n;
});

function crc32(bytes: Uint8Array): number {
    let crc = -1;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC_TABLE[(crc ^ bytes[i]!) & 255]! ^ crc >>> 8;
    }
    return ~crc >>> 0;
}

async function read(source: ZipSource, start: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
    if (start < 0 || end < start || end > source.size) {
        throw new ZipError("damaged");
    }
    try {
        return new Uint8Array(await source.slice(start, end).arrayBuffer());
    } catch (cause) {
        throw new ZipError("unreadable", null, { cause });
    }
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function decodeName(raw: Uint8Array, saysUtf8: boolean): string {
    try {
        // Also without the mark: macOS writes UTF-8 and does not say so
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    } catch {
        const name = Array.from(raw, (byte) => byte < 128 ? String.fromCharCode(byte) : CP437[byte - 128]).join("");
        if (saysUtf8) {
            throw new ZipError("path-encoding", name);
        }
        return name;
    }
}

/** Where the list of files is */
async function findList(source: ZipSource): Promise<{ start: number; end: number; count: number }> {
    // The end record is followed by a comment of at most 65,535 bytes
    const tailStart = Math.max(0, source.size - END_SIZE - 0xffff);
    const tail = await read(source, tailStart, source.size);
    const view = viewOf(tail);
    let at = tail.length - END_SIZE;
    while (at >= 0 && !(view.getUint32(at, true) === END && at + END_SIZE + view.getUint16(at + 20, true) === tail.length)) {
        at--;
    }
    if (at < 0) {
        const head = await read(source, 0, Math.min(4, source.size));
        throw new ZipError(head.length === 4 && viewOf(head).getUint32(0, true) === LOCAL_HEADER ? "truncated" : "not-a-zip");
    }
    const count = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 12, true);
    const start = view.getUint32(at + 16, true);
    if (at >= 20 && view.getUint32(at - 20, true) === ZIP64_LOCATOR || count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
        throw new ZipError("unsupported", null, { detail: "The zip uses the format for very large zips (Zip64), which jZed cannot open." });
    }
    if (view.getUint32(at + 4, true) !== 0) {
        throw new ZipError("unsupported", null, { detail: "The zip is one part of several. jZed cannot open it." });
    }
    if (start + size !== tailStart + at) {
        throw new ZipError("damaged");
    }
    if (size > MAX_LIST_BYTES) {
        throw new ZipError("too-large", null, { detail: "The zip's list of files is too long." });
    }
    return { start, end: start + size, count };
}

/** The files in the list, after all checks that need no unpacking */
async function readList(source: ZipSource, limits: ZipLimits): Promise<Entry[]> {
    const { start, end, count } = await findList(source);
    const list = await read(source, start, end);
    const view = viewOf(list);
    const paths = new PathCheck();
    const entries: Entry[] = [];
    let found = 0;
    let at = 0;
    while (at < list.length) {
        if (at + 46 > list.length || view.getUint32(at, true) !== CENTRAL_HEADER) {
            throw new ZipError("damaged");
        }
        const flags = view.getUint16(at + 8, true);
        const method = view.getUint16(at + 10, true);
        const nameEnd = at + 46 + view.getUint16(at + 28, true);
        const next = nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
        if (next > list.length) {
            throw new ZipError("damaged");
        }
        const rawName = list.subarray(at + 46, nameEnd);
        const path = decodeName(rawName, (flags & 0x800) !== 0);
        // Unix systems put the kind of file here; others leave it 0
        const kind = view.getUint32(at + 38, true) >>> 28;
        if (kind === 0xa) {
            throw new ZipError("link", path);
        }
        if (kind !== 0 && kind !== 8 && kind !== 4 || kind === 4 && !path.endsWith("/")) {
            throw new ZipError("special-file", path);
        }
        // Bit 0: the content is encrypted. Bit 13: parts of the list are
        if (flags & 0x2001) {
            throw new ZipError("encrypted", path);
        }
        if (path.endsWith("/")) {
            paths.addFolder(path.slice(0, -1));
        } else {
            paths.addFile(path);
            if (method !== 0 && method !== 8) {
                throw new ZipError("unsupported", path, { detail: "The zip uses a kind of compression that jZed cannot open." });
            }
            const entry: Entry = {
                path, rawName,
                deflated: method === 8,
                crc: view.getUint32(at + 16, true),
                packedSize: view.getUint32(at + 20, true),
                statedSize: view.getUint32(at + 24, true),
                headerOffset: view.getUint32(at + 42, true),
                dataEnd: start
            };
            if (!isLeftOut(path) && entries.push(entry) > limits.files) {
                throw new ZipError("too-many-files", null, {
                    detail: `The zip contains more than ${limits.files.toLocaleString("en")} files, the most that jZed opens.`
                });
            }
        }
        found++;
        at = next;
    }
    if (found !== count) {
        throw new ZipError("damaged");
    }
    return entries;
}

/** Unpacks one file. `count` is told of all bytes as they appear, and throws at the limit. */
async function unpack(source: ZipSource, entry: Entry, room: number, count: (bytes: number) => void): Promise<Uint8Array<ArrayBuffer>> {
    const { path, rawName, statedSize, headerOffset } = entry;
    const damaged = (cause?: unknown) => new ZipError("damaged", path, { cause });
    const header = await read(source, headerOffset, headerOffset + 30 + rawName.length);
    const view = viewOf(header);
    // The same name in both places: other programs may go by the other one
    if (view.getUint32(0, true) !== LOCAL_HEADER || view.getUint16(26, true) !== rawName.length ||
        rawName.some((byte, i) => byte !== header[30 + i])) {
        throw damaged();
    }
    const start = headerOffset + header.length + view.getUint16(28, true);
    const end = start + entry.packedSize;
    if (end > entry.dataEnd) {
        throw damaged();
    }

    // At most what may still be unpacked, whatever the zip states
    const bytes = new Uint8Array(Math.min(statedSize, room));
    let length = 0;
    const take = (chunk: Uint8Array) => {
        if (length + chunk.length > statedSize) {
            throw new ZipError("wrong-size", path);
        }
        count(chunk.length);
        bytes.set(chunk, length);
        length += chunk.length;
    };

    let output: Uint8Array[] = [];
    let silent = 0;
    const inflate = new Inflate((chunk) => output.push(chunk));
    for (let at = start; at < end; at += READ_SIZE) {
        const piece = await read(source, at, Math.min(at + READ_SIZE, end));
        if (!entry.deflated) {
            take(piece);
            continue;
        }
        for (let from = 0; from < piece.length; from += INFLATE_STEP) {
            const step = piece.subarray(from, from + INFLATE_STEP);
            try {
                inflate.push(step, at + from + step.length === end);
            } catch (cause) {
                throw damaged(cause);
            }
            silent = output.some((chunk) => chunk.length) ? 0 : silent + step.length;
            if (silent > MAX_SILENT) {
                throw damaged();
            }
            output.forEach(take);
            output = [];
        }
    }
    if (length !== statedSize) {
        throw new ZipError("wrong-size", path);
    }
    if (crc32(bytes) !== entry.crc) {
        throw new ZipError("wrong-checksum", path);
    }
    return bytes;
}

/**
 * Opens a zip: checks its list of files and returns them, sorted. Each file is
 * unpacked when it is read, and that can still fail: on damaged data, a wrong
 * size, or the limit of bytes, which counts all files read so far. `size` is
 * only what the zip states.
 */
export async function openZip(source: ZipSource, limits: ZipLimits = ZIP_LIMITS): Promise<(ProjectFile & { readonly size: number })[]> {
    const entries = await readList(source, limits);
    let total = 0;
    return sortFiles(entries).map((entry) => {
        // Reading a file again does not count it twice
        let own = 0;
        return {
            path: entry.path,
            size: entry.statedSize,
            async read() {
                total -= own;
                own = 0;
                return unpack(source, entry, limits.bytes - total, (bytes) => {
                    own += bytes;
                    total += bytes;
                    if (total > limits.bytes) {
                        throw new ZipError("too-large", null, {
                            detail: `The zip unpacks to more than ${(limits.bytes / 1e6).toLocaleString("en")} MB, the most that jZed opens.`
                        });
                    }
                });
            }
        };
    });
}
