/**
 * The files of a zip project and the rules for their paths. A path here is
 * relative, with "/" between its parts and none at the start: `src/main.js`.
 */
import { foldPath } from "../fs/paths.ts";
import { ZipError } from "./errors.ts";

/** One file, wherever it is kept. `read` can be called more than once. */
export interface ProjectFile {
    readonly path: string;
    read(): Promise<Uint8Array<ArrayBuffer>>;
}

/** Longest name of a file or folder, in bytes of UTF-8: what common disks can hold */
export const MAX_NAME_BYTES = 255;
/** Longest path, in bytes of UTF-8 */
export const MAX_PATH_BYTES = 1024;
/** Most folders, so that a few files with deep paths cannot make millions */
export const MAX_FOLDERS = 20_000;

const encoder = new TextEncoder();

/** Throws unless `path` is the path of something inside the project. */
export function checkPath(path: string): void {
    const parts = path.split("/");
    const refuse = (code: ConstructorParameters<typeof ZipError>[0]): never => {
        throw new ZipError(code, path);
    };
    if (/\p{Cs}/u.test(path)) {
        refuse("path-encoding");
    }
    if (/^([\\/]|[A-Za-z]:([\\/]|$))/.test(path)) {
        refuse("path-absolute");
    }
    if (/\p{Cc}/u.test(path)) {
        refuse("path-control");
    }
    if (path.includes("\\")) {
        refuse("path-backslash");
    }
    if (parts.includes("")) {
        refuse("path-empty");
    }
    if (parts.includes("..") || parts.includes(".")) {
        refuse("path-outside");
    }
    if (encoder.encode(path).length > MAX_PATH_BYTES || parts.some((part) => encoder.encode(part).length > MAX_NAME_BYTES)) {
        refuse("path-long");
    }
}

/**
 * Files that are no part of a project: what macOS adds to its zips beside the
 * contents, and Chrome's temporary files of writes in progress (the private
 * storage has them too). Left out when reading, hashing and writing alike.
 */
export function isLeftOut(path: string): boolean {
    return path.startsWith("__MACOSX/") || path.endsWith(".crswap");
}

/**
 * Checks paths one after another. Two that would be the same on a disk that
 * ignores capitals or Unicode forms are refused, for files and folders alike,
 * and so is a path that is both a file and a folder.
 */
export class PathCheck {
    /** Folded path to the first spelling, with "/" at the end for a folder */
    private readonly seen = new Map<string, string>();
    private folders = 0;

    addFolder(path: string): void {
        checkPath(path);
        this.addFolders(path.split("/"), path);
    }

    addFile(path: string): void {
        checkPath(path);
        this.addFolders(path.split("/").slice(0, -1), path);
        const folded = foldPath(path);
        if (this.seen.has(folded)) {
            throw new ZipError("same-name", path);
        }
        this.seen.set(folded, path);
    }

    private addFolders(parts: string[], path: string): void {
        for (let length = 1; length <= parts.length; length++) {
            const folder = parts.slice(0, length).join("/");
            const folded = foldPath(folder);
            const known = this.seen.get(folded);
            if (known === undefined) {
                if (++this.folders > MAX_FOLDERS) {
                    throw new ZipError("too-many-folders");
                }
                this.seen.set(folded, folder + "/");
            } else if (known !== folder + "/") {
                throw new ZipError("same-name", path);
            }
        }
    }
}

/** A UTF-16 code unit's place in the order of code points: surrogates come last */
function rank(unit: number): number {
    return unit >= 0xe000 ? unit - 0x800 : unit >= 0xd800 ? unit + 0x2000 : unit;
}

/** The order of files in the hash and in a zip: by code points, which is also the order of the UTF-8 bytes. */
export function comparePaths(a: string, b: string): number {
    const length = Math.min(a.length, b.length);
    for (let i = 0; i < length; i++) {
        if (a.charCodeAt(i) !== b.charCodeAt(i)) {
            return rank(a.charCodeAt(i)) - rank(b.charCodeAt(i));
        }
    }
    return a.length - b.length;
}

export function sortFiles<T extends { readonly path: string }>(files: Iterable<T>): T[] {
    return [...files].sort((a, b) => comparePaths(a.path, b.path));
}
