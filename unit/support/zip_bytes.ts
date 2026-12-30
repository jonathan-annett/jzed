/** Zips written byte by byte, so that they can hold what no program would write */
import { deflateRawSync, crc32 } from "node:zlib";

export interface RawEntry {
    /** The name as text, or its bytes */
    name: string | Uint8Array;
    data?: string | Uint8Array;
    /** Stands in the file instead of the packed `data` */
    packed?: Uint8Array;
    stored?: boolean;
    /** Lies: what the zip says instead of the truth */
    size?: number;
    crc?: number;
    method?: number;
    flags?: number;
    /** The Unix mode, with the kind of file */
    mode?: number;
    /** The name in front of the data, if not the one in the list */
    localName?: string;
    localOffset?: number;
    packedSize?: number;
}

const bytes = (value: string | Uint8Array) => typeof value === "string" ? Buffer.from(value) : Buffer.from(value);

/** `end`: changes the end record before it is added */
export function zipBytes(entries: RawEntry[], end: (record: Buffer) => void = () => {}): Uint8Array<ArrayBuffer> {
    const front: Buffer[] = [];
    const list: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const data = bytes(entry.data ?? "");
        const packed = entry.packed ? Buffer.from(entry.packed) : entry.stored ? data : deflateRawSync(data);
        const common = (name: Buffer) => {
            const part = Buffer.alloc(26);
            part.writeUInt16LE(20, 0);
            part.writeUInt16LE(entry.flags ?? 0x800, 2);
            part.writeUInt16LE(entry.method ?? (entry.stored ? 0 : 8), 4);
            part.writeUInt32LE((entry.crc ?? crc32(data)) >>> 0, 10);
            part.writeUInt32LE(entry.packedSize ?? packed.length, 14);
            part.writeUInt32LE(entry.size ?? data.length, 18);
            part.writeUInt16LE(name.length, 22);
            return part;
        };
        const localName = bytes(entry.localName ?? entry.name);
        const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common(localName), localName, packed]);
        const name = bytes(entry.name);
        const rest = Buffer.alloc(14);
        rest.writeUInt32LE(((entry.mode ?? 0) * 0x10000) >>> 0, 6);
        rest.writeUInt32LE(entry.localOffset ?? offset, 10);
        list.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), common(name), rest, name);
        front.push(local);
        offset += local.length;
    }
    const directory = Buffer.concat(list);
    const record = Buffer.alloc(22);
    record.write("PK\x05\x06", "latin1");
    record.writeUInt16LE(entries.length, 8);
    record.writeUInt16LE(entries.length, 10);
    record.writeUInt32LE(directory.length, 12);
    record.writeUInt32LE(offset, 16);
    end(record);
    return new Uint8Array(Buffer.concat([...front, directory, record]));
}

export const blob = (data: Uint8Array<ArrayBuffer>) => new Blob([data]);
export const zipOf = (...entries: RawEntry[]) => blob(zipBytes(entries));
