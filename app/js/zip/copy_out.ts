/** Copying the files of a browser project into a folder on the user's disk, and checking them there */
import { foldName } from "../sandbox/policy.ts";
import { ContentsHash } from "./contents_hash.ts";
import { ZipError } from "./errors.ts";
import { PathCheck, sortFiles, type ProjectFile } from "./paths.ts";
import { startPhase, type Check, type Progress } from "./progress.ts";

/**
 * The data of version control programs, which is not copied. Settings in it can
 * make those programs run others, and a zip can come from anyone. Chrome refuses `.git` in a real folder anyway. The other names
 * that are closed to extensions (such as `.docker`) are ordinary contents of a
 * project here: they are copied, as leaving them out would lose files for nothing.
 */
const VERSION_CONTROL = new Set([".git", ".hg", ".svn", ".jj"]);

export interface Split {
    readonly files: readonly ProjectFile[];
    /** What is not copied: the paths of the version control folders, or files of that name */
    readonly leftOut: readonly string[];
}

/** Throws a `ZipError` if two files would become one on some disks, or a name fits nowhere */
export function splitFiles(all: Iterable<ProjectFile>): Split {
    const files: ProjectFile[] = [];
    const leftOut = new Set<string>();
    const paths = new PathCheck();
    for (const file of sortFiles(all)) {
        const parts = file.path.split("/");
        const at = parts.findIndex((part) => VERSION_CONTROL.has(foldName(part)));
        if (at >= 0) {
            leftOut.add(parts.slice(0, at + 1).join("/"));
        } else {
            paths.addFile(file.path);
            files.push(file);
        }
    }
    return { files, leftOut: [...leftOut] };
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const nameOf = (error: unknown) => (error as { name?: string } | null)?.name;

/** A sentence for the user is in `message` */
export class CopyError extends Error {}

/** What is in the way in the folder, by what the browser throws */
const blocked = (path: string) => new CopyError(`In that folder, a file has the name of a folder of the project, or the other way round (${path}).`);

/** Something that the browser did not let jZed write, though it may write to the folder */
export interface Skipped {
    readonly path: string;
    /** So many files in it, if it is a folder */
    files: number | null;
    /** In words, to go behind the path */
    readonly why: string;
}

/** `.pyc` of `lib/a.PYC`; empty if the name has none, as `.bashrc` */
const typeOf = (path: string) => /[^/](\.[^./]+)$/.exec(path)?.[1]!.toLowerCase() ?? "";

/**
 * What is left out of one conversion because the browser refuses it. Chrome has
 * names that no page may create in a real folder, and file types about which it
 * asks the user for every single file. Nothing that was refused is tried again,
 * nor after such a question another file of that type.
 */
export class Refusals {
    readonly skipped: Skipped[] = [];
    private readonly files = new Set<string>();
    private readonly folders = new Map<string, Skipped>();
    private readonly types = new Set<string>();

    constructor(private readonly root: FileSystemDirectoryHandle) {}

    /** Whether `error` is about one entry only. A permission that has lapsed is about all of them */
    private async isOfOne(error: unknown): Promise<boolean> {
        return nameOf(error) === "SecurityError" || nameOf(error) === "NotAllowedError" &&
            await this.root.queryPermission?.({ mode: "readwrite" }).catch(() => null) === "granted";
    }

    /** Notes a refused folder, given with "/" at its end. False if `error` is something else */
    async folder(path: string, error: unknown): Promise<boolean> {
        if (!await this.isOfOne(error)) {
            return false;
        }
        const entry = { path: path.slice(0, -1), files: 0, why: `the browser refused it (${messageOf(error)})` };
        this.folders.set(path, entry);
        this.skipped.push(entry);
        return true;
    }

    /** The same of a file. `left`: what is there now, in words */
    async file(path: string, error: unknown, left = ""): Promise<boolean> {
        if (!await this.isOfOne(error)) {
            return false;
        }
        this.files.add(path);
        this.skipped.push({ path, files: null, why: `the browser refused it (${messageOf(error)})${left}` });
        if (nameOf(error) === "NotAllowedError" && typeOf(path)) {
            this.types.add(typeOf(path));
        }
        return true;
    }

    hasFolderOf(path: string): boolean {
        return path.split("/").some((_, i, parts) => i > 0 && this.folders.has(parts.slice(0, i).join("/") + "/"));
    }

    /** Whether not to try this file. Call it once for each when copying: it is counted then */
    covers(path: string): boolean {
        for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
            const folder = this.folders.get(path.slice(0, at + 1));
            if (folder) {
                folder.files!++;
                return true;
            }
        }
        if (this.files.has(path)) {
            return true;
        }
        const type = typeOf(path);
        if (this.types.has(type)) {
            this.skipped.push({ path, files: null, why: `not tried, as the browser had refused another ${type} file` });
            return true;
        }
        return false;
    }
}

/** Finds the folder of a file; asks the disk once for each */
class Folders {
    private readonly known = new Map<string, FileSystemDirectoryHandle>();

    constructor(private readonly root: FileSystemDirectoryHandle, private readonly create: boolean, private readonly refusals: Refusals) {}

    /** `null` if it is not there and is not to be made, or if the browser refuses it */
    async of(path: string): Promise<FileSystemDirectoryHandle | null> {
        let folder = this.root;
        let walked = "";
        for (const part of path.split("/").slice(0, -1)) {
            walked += part + "/";
            const known = this.known.get(walked);
            try {
                folder = known ?? await folder.getDirectoryHandle(part, { create: this.create });
            } catch (error) {
                if (nameOf(error) === "NotFoundError" && !this.create) {
                    return null;
                }
                if (nameOf(error) === "TypeMismatchError") {
                    throw blocked(walked.slice(0, -1));
                }
                if (await this.refusals.folder(walked, error)) {
                    return null;
                }
                throw error;
            }
            this.known.set(walked, folder);
        }
        return folder;
    }
}

/** `null` if the browser refuses even to look */
async function isThere(folder: FileSystemDirectoryHandle, path: string, refusals: Refusals): Promise<boolean | null> {
    try {
        await folder.getFileHandle(path.slice(path.lastIndexOf("/") + 1));
        return true;
    } catch (error) {
        if (nameOf(error) === "NotFoundError") {
            return false;
        }
        if (await refusals.file(path, error)) {
            return null;
        }
        // Such as a name that the disk or the browser does not allow
        throw nameOf(error) === "TypeMismatchError" ? blocked(path) : new CopyError(`${path} cannot be written there (${messageOf(error)}).`, { cause: error });
    }
}

/** What the folder holds: nothing is written */
export async function lookInto(root: FileSystemDirectoryHandle, files: readonly ProjectFile[], refusals: Refusals): Promise<{ empty: boolean; existing: ReadonlySet<string> }> {
    const empty = !!(await root.values()[Symbol.asyncIterator]().next()).done;
    const existing = new Set<string>();
    const folders = new Folders(root, false, refusals);
    for (const { path } of empty ? [] : files) {
        // Counted when copying, not here
        const folder = refusals.hasFolderOf(path) ? null : await folders.of(path);
        if (folder && await isThere(folder, path, refusals)) {
            existing.add(path);
        }
    }
    return { empty, existing };
}

/** What has been written, also if copying ends early */
export interface Copied {
    files: number;
    /** So many of them replaced a file that was there */
    replaced: number;
}

/**
 * Copies the files, then reads all that were copied back and compares. What the
 * browser refuses is left out, and is in `refusals` then. Writes only over
 * the files in `mayReplace`: one that has turned up since the user was asked ends it.
 */
export async function copyInto(
    root: FileSystemDirectoryHandle, files: readonly ProjectFile[], mayReplace: ReadonlySet<string>, refusals: Refusals,
    copied: Copied, progress: Progress, check: Check
): Promise<void> {
    const folders = new Folders(root, true, refusals);
    const expected = new ContentsHash();
    const written: { path: string; folder: FileSystemDirectoryHandle }[] = [];
    startPhase(progress, "copy", files.length);
    for (const file of files) {
        check();
        if (refusals.covers(file.path)) {
            continue;
        }
        const bytes = await file.read();
        check();
        const folder = await folders.of(file.path);
        if (!folder) {
            // Refused just now: this counts the file
            refusals.covers(file.path);
            continue;
        }
        const name = file.path.slice(file.path.lastIndexOf("/") + 1);
        const existed = await isThere(folder, file.path, refusals);
        if (existed === null) {
            continue;
        }
        if (existed && !mayReplace.has(file.path)) {
            throw new CopyError(`${file.path} has appeared in the folder meanwhile. It was not overwritten.`);
        }
        try {
            // An existing file keeps its content until the stream is closed
            const stream = await (await folder.getFileHandle(name, { create: true })).createWritable();
            try {
                await stream.write(bytes);
                await stream.close();
            } catch (error) {
                await stream.abort().catch(() => {});
                throw error;
            }
        } catch (cause) {
            // It was created empty, if the browser went as far as that
            const removed = existed || await folder.removeEntry(name).then(() => true, (error: unknown) => nameOf(error) === "NotFoundError");
            if (await refusals.file(file.path, cause, existed ? "; the file that was there is as it was" : removed ? "" : "; an empty file may be there")) {
                continue;
            }
            throw new CopyError(`${file.path} could not be written (${messageOf(cause)}).`, { cause });
        }
        expected.add(file.path, bytes);
        written.push({ path: file.path, folder });
        copied.files++;
        copied.replaced += existed ? 1 : 0;
        progress.files++;
        progress.bytes += bytes.length;
    }

    const found = new ContentsHash();
    startPhase(progress, "check", written.length);
    for (const { path, folder } of written) {
        check();
        const file = await (await folder.getFileHandle(path.slice(path.lastIndexOf("/") + 1))).getFile();
        const bytes = new Uint8Array(await file.arrayBuffer());
        found.add(path, bytes);
        progress.files++;
        progress.bytes += bytes.length;
    }
    if (found.digest() !== expected.digest()) {
        throw new CopyError("What was read back from the folder is not what was written.");
    }
}

/** The sentence for the user */
export const copyFailure = (error: unknown) => error instanceof ZipError ? error.message.replace(/^The zip contains/, "The project contains") : messageOf(error);
