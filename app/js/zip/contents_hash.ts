/**
 * The hash by which a zip project is recognised: of its contents, not of the
 * zip file. SHA-256 over all files, in the order of `comparePaths`, each as
 *
 *     length of the path    8 bytes, big-endian
 *     the path              UTF-8, "/" between the parts, none at the start
 *     length of the file    8 bytes, big-endian
 *     the file's bytes
 *
 * Folders are not part of it, nor are the files of `isLeftOut`. The lengths keep
 * a path and its content, and one file and the next, from running together.
 */
import { comparePaths, isLeftOut, sortFiles, type ProjectFile } from "./paths.ts";
import { Sha256 } from "./sha256.ts";

export class ContentsHash {
    private readonly hash = new Sha256();
    private last: string | null = null;

    /** Files must come in order, each path once. */
    add(path: string, bytes: Uint8Array): void {
        if (this.last !== null && comparePaths(this.last, path) >= 0) {
            throw new Error(`Out of order for the contents hash: ${path}`);
        }
        this.last = path;
        this.addPart(new TextEncoder().encode(path));
        this.addPart(bytes);
    }

    /** Lower-case hex. Ends the use of this object. */
    digest(): string {
        return this.hash.digest();
    }

    private addPart(bytes: Uint8Array): void {
        const length = new Uint8Array(8);
        new DataView(length.buffer).setBigUint64(0, BigInt(bytes.length));
        this.hash.update(length).update(bytes);
    }
}

/** The contents hash of files in any order. Holds one file in memory at a time. */
export async function contentsHash(files: Iterable<ProjectFile>): Promise<string> {
    const hash = new ContentsHash();
    for (const file of sortFiles(files)) {
        if (!isLeftOut(file.path)) {
            hash.add(file.path, await file.read());
        }
    }
    return hash.digest();
}
