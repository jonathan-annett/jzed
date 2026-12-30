/** Writing a zip to a file on the user's disk, so that a failure leaves what was there */
import type { FileStamp } from "./handles.ts";
import { checkOf } from "./progress.ts";

const PIECE = 8_000_000;

export const stampOf = ({ size, lastModified }: File): FileStamp => ({ size, modified: lastModified });
export const sameStamp = (a: FileStamp, b: FileStamp) => a.size === b.size && a.modified === b.modified;

/** What was read back is not what was written */
export class NotAsWritten extends Error {}

async function sameBytes(a: Blob, b: Blob): Promise<boolean> {
    if (a.size !== b.size) {
        return false;
    }
    for (let at = 0; at < a.size; at += PIECE) {
        const [one, two] = (await Promise.all([a, b].map((blob) => blob.slice(at, at + PIECE).arrayBuffer())))
            .map((buffer) => new Uint8Array(buffer)) as [Uint8Array, Uint8Array];
        if (one.some((byte, i) => byte !== two[i])) {
            return false;
        }
    }
    return true;
}

/**
 * Writes `zip` and reads it back. The browser collects what is written in a file
 * of its own and puts that in place only when the stream is closed: before that,
 * a failure or `cancelled()` leaves the file as it was.
 */
export async function writeZipFile(handle: FileSystemFileHandle, zip: Blob, cancelled: () => boolean): Promise<FileStamp> {
    const check = checkOf(cancelled);
    check();
    const stream = await handle.createWritable();
    try {
        for (let at = 0; at < zip.size; at += PIECE) {
            await stream.write(zip.slice(at, at + PIECE));
            check();
        }
        await stream.close();
    } catch (error) {
        await stream.abort().catch(() => {});
        throw error;
    }
    const written = await handle.getFile();
    if (!await sameBytes(written, zip)) {
        throw new NotAsWritten("What was read back is not what was written");
    }
    return stampOf(written);
}
