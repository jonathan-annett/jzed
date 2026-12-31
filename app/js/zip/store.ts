/**
 * The browser projects, in the browser's private storage for this site (the
 * origin private file system). One made new, one unpacked from a zip, and later
 * one from elsewhere are the same thing with another `source` in the record:
 *
 *     zip-projects/<id>/files/...      the project's files
 *     zip-projects/<id>/project.json   its record
 *     zip-projects/<id>/origin.json    for one that was fetched from elsewhere: what was fetched (`github_origin.ts`)
 *
 * The folder has the name that it had when zips were the only source. It cannot
 * be renamed there, and copying a user's files to give it another name would risk
 * them for nothing. So all projects are in it, old and new.
 *
 * The record is written last, and removed first. A folder without one is what
 * is left of an interrupted unpack or delete: never a project, and removed by
 * `cleanUp`. Nothing is kept anywhere else.
 */
import { BROWSER_SCHEME, ZIP_SCHEME } from "../fs/zip_address.ts";
import { ContentsHash } from "./contents_hash.ts";
import { ZipError } from "./errors.ts";
import { projectNameError, uniqueName } from "./new_project.ts";
import { isLeftOut, PathCheck, sortFiles, type ProjectFile } from "./paths.ts";
import { openZip, ZIP_LIMITS, type ZipLimits, type ZipSource } from "./read.ts";
import { writeZip, type MadeZip } from "./write.ts";

/** The folder in the private storage that holds everything of this module */
export const STORE_FOLDER = "zip-projects";
const FILES = "files";
const RECORD = "project.json";
const ORIGIN = "origin.json";
/** Held while a name is chosen and its record written, so that two tabs do not take one name */
const NAMES_LOCK = "jzed-browser-project-names";
const REMOVE_ATTEMPTS = 5;
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Where a project came from */
export type ProjectSource =
    | { readonly kind: "new" }
    /** `name`: of the zip, such as `site.zip` */
    | { readonly kind: "zip"; readonly name: string }
    /**
     * `ref`: the branch, tag or commit that was asked for, or "" for none. `fetched`: when, in milliseconds since 1970.
     * `private`: only of a private repository, and then true; with it `canPush`, whether GitHub said then that it may be written to
     */
    | { readonly kind: "github"; readonly owner: string; readonly repo: string; readonly ref: string; readonly commit: string; readonly fetched?: number;
        readonly private?: true; readonly canPush?: boolean };

/** What is kept about a project. Dates are in milliseconds since 1970. */
export interface ProjectRecord {
    /** How it is written down: 1 is of the first version, which had zips only. A record keeps its version */
    readonly version: 1 | 2;
    readonly id: string;
    /** What the user named it, or the name of the zip: hostile text */
    readonly name: string;
    readonly source: ProjectSource;
    /** Whether there is a zip on the user's side that is this project's: the one it came from, or one it was saved to */
    readonly hasZip: boolean;
    /** Of the contents at first */
    readonly hashOpened: string;
    /** Of the zip made last, or null if none was made yet */
    readonly hashSaved: string | null;
    /** Goes up with every change */
    readonly revision: number;
    /** The revision that a zip on the user's side holds, or `NO_COPY` */
    readonly savedRevision: number;
    /** When it was made here */
    readonly opened: number;
    readonly changed: number | null;
    readonly saved: number | null;
    /**
     * Only while the user has made the project read only, and then true: nothing of its files is changed.
     * Ask `isReadOnly`: a record without it, or with anything else there, is of a project that can be changed
     */
    readonly readOnly?: true;
    /**
     * Only of a project that was made of a zip or of a repository and has not been opened yet, and then true:
     * its readme is shown at the first opening (`readme.ts`). Taken away by `endFirstOpening`
     */
    readonly firstOpening?: true;
}

const NO_COPY = -1;

/** The project's own address: see `../fs/zip_address.ts` */
export const projectAddress = ({ version, id }: ProjectRecord) => (version === 1 ? ZIP_SCHEME : BROWSER_SCHEME) + id;

/** True while the user has made the project read only. It is not, unless its record says so in exactly this way */
export const isReadOnly = (record: ProjectRecord) => record.readOnly === true;

/** True if no zip on the user's side has the latest changes */
export function isChanged(record: ProjectRecord): boolean {
    return record.revision !== record.savedRevision;
}

/** True if the project's files are now what a zip with this contents hash holds */
export function holdsContents(record: ProjectRecord, hash: string): boolean {
    return isChanged(record) ? record.revision === 0 && record.hashOpened === hash : (record.hashSaved ?? record.hashOpened) === hash;
}

type Fields = { readonly [name: string]: unknown };
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const orNull = (type: string) => (value: unknown) => value === null || typeof value === type;

function isSource(value: unknown): value is ProjectSource {
    return isObject(value) && (value.kind === "new" || value.kind === "zip" && isText(value.name) ||
        value.kind === "github" && [value.owner, value.repo, value.ref, value.commit].every(isText));
}

/** Reads what is in the store. Null for what this version does not know: a later one may have written it */
export function readStored(value: unknown, id: string): ProjectRecord | null {
    if (!isObject(value) || value.id !== id || !isText(value.name) || !isText(value.hashOpened) || !orNull("string")(value.hashSaved) ||
        !Number.isInteger(value.revision) || !Number.isInteger(value.savedRevision) || typeof value.opened !== "number" ||
        ![value.changed, value.saved].every(orNull("number"))) {
        return null;
    }
    if (value.version === 1) {
        const { origin, ...rest } = value;
        return isObject(origin) && origin.kind === "file" ?
            { ...rest, source: { kind: "zip", name: value.name }, hasZip: true } as unknown as ProjectRecord : null;
    }
    return value.version === 2 && isSource(value.source) && typeof value.hasZip === "boolean" ? value as unknown as ProjectRecord : null;
}

/** A project of the first version is written as that one did, which then can still open it */
export function toStored(record: ProjectRecord): object {
    if (record.version !== 1) {
        return record;
    }
    const { source, hasZip, ...rest } = record;
    return { ...rest, origin: { kind: "file" } };
}

/** What is used of `navigator.locks`: tabs must not work on one project at once */
export interface ProjectLocks {
    request<T>(name: string, options: { ifAvailable?: boolean }, action: (lock: unknown) => Promise<T>): Promise<T>;
}

function isNotFound(error: unknown): boolean {
    return error instanceof DOMException && error.name === "NotFoundError";
}

/** Runs `action`; what the storage throws becomes a `ZipError` with a sentence */
async function stored<T>(action: () => Promise<T>): Promise<T> {
    try {
        return await action();
    } catch (cause) {
        if (cause instanceof ZipError) {
            throw cause;
        }
        const full = cause instanceof Error && cause.name === "QuotaExceededError";
        throw new ZipError(full ? "storage-full" : "storage", null, { cause });
    }
}

async function writeFile(folder: FileSystemDirectoryHandle, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    const file = await folder.getFileHandle(name, { create: true });
    // The content appears when the stream is closed, all at once
    const stream = await file.createWritable();
    try {
        await stream.write(bytes);
        await stream.close();
    } catch (error) {
        await stream.abort().catch(() => {});
        throw error;
    }
}

export class ProjectStore {
    private constructor(
        private readonly root: FileSystemDirectoryHandle,
        private readonly locks: ProjectLocks
    ) {}

    /** `storage`: from `navigator.storage.getDirectory()`. `locks`: `navigator.locks` */
    static async open(storage: FileSystemDirectoryHandle, locks: ProjectLocks): Promise<ProjectStore> {
        return new ProjectStore(await stored(() => storage.getDirectoryHandle(STORE_FOLDER, { create: true })), locks);
    }

    /** Unpacks a zip into a new project: all of it, or nothing. */
    async unpack(zip: ZipSource, name: string, limits: ZipLimits = ZIP_LIMITS): Promise<ProjectRecord> {
        return this.create(await openZip(zip, limits), name, { kind: "zip", name });
    }

    /**
     * Makes a project of files from anywhere: all of them, or nothing. Limits are up to the files' source.
     * `origin`: what is kept beside the record about where the files came from, as JSON.
     * `unique`: the name gets a number behind it if another project has it already.
     * `readOnly`: the project is read only from the start: see `setReadOnly`.
     */
    async create(files: Iterable<ProjectFile>, name: string, source: ProjectSource, origin: object | null = null, unique = false, readOnly = false): Promise<ProjectRecord> {
        const sorted = sortFiles(files).filter((file) => !isLeftOut(file.path));
        const paths = new PathCheck();
        sorted.forEach((file) => paths.addFile(file.path));

        const id = crypto.randomUUID();
        return this.locked(id, async () => {
            try {
                const project = await this.root.getDirectoryHandle(id, { create: true });
                const folders = new Map([["", await project.getDirectoryHandle(FILES, { create: true })]]);
                const hash = new ContentsHash();
                for (const file of sorted) {
                    const bytes = await file.read();
                    hash.add(file.path, bytes);
                    const parts = file.path.split("/");
                    const fileName = parts.pop()!;
                    let folder = folders.get("")!;
                    let path = "";
                    for (const part of parts) {
                        path += part + "/";
                        const known = folders.get(path);
                        folder = known ?? await folder.getDirectoryHandle(part, { create: true });
                        folders.set(path, folder);
                    }
                    await writeFile(folder, fileName, bytes);
                }
                if (origin) {
                    await writeFile(project, ORIGIN, new TextEncoder().encode(JSON.stringify(origin)));
                }
                const write = async (name: string) => {
                    const record: ProjectRecord = {
                        version: 2, id, name, source, hasZip: source.kind === "zip",
                        hashOpened: hash.digest(), hashSaved: null,
                        revision: 0, savedRevision: source.kind === "zip" ? 0 : NO_COPY,
                        opened: Date.now(), changed: null, saved: null, ...readOnly ? { readOnly: true as const } : {},
                        ...source.kind !== "new" ? { firstOpening: true as const } : {}
                    };
                    await this.writeRecord(record);
                    return record;
                };
                // The name is chosen last, when the files are there: fetching them can take long
                return await (unique ? this.locks.request(NAMES_LOCK, {}, async () =>
                    write(uniqueName(name, (await this.list()).map((record) => record.name)))) : write(name));
            } catch (error) {
                await this.removeHalfMade(id);
                throw error;
            }
        });
    }

    /** Makes a project that the user has named. Rejects with a `ZipError` "name" if there is one of that name, also from another tab */
    async createNamed(files: Iterable<ProjectFile>, name: string): Promise<ProjectRecord> {
        return stored(() => this.locks.request(NAMES_LOCK, {}, async () => {
            const problem = projectNameError(name, (await this.list()).map((record) => record.name));
            if (problem) {
                throw new ZipError("name", null, { detail: problem });
            }
            return this.create(files, name, { kind: "new" });
        }));
    }

    /** The browser may hold a file for a moment after a failed write. What is left all the same, cleanUp removes later */
    private async removeHalfMade(id: string): Promise<void> {
        for (let attempt = 1; ; attempt++) {
            try {
                return await this.root.removeEntry(id, { recursive: true });
            } catch (error) {
                if (isNotFound(error) || attempt === REMOVE_ATTEMPTS) {
                    return;
                }
                console.warn("The browser still holds a file of a project that was not made", String(error));
                await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
            }
        }
    }

    /** All projects, the one opened last first. A record that this version cannot read is left out. */
    async list(): Promise<ProjectRecord[]> {
        return stored(async () => {
            const records: ProjectRecord[] = [];
            for (const id of await this.ids()) {
                const record = await this.readRecord(id);
                if (typeof record === "object") {
                    records.push(record);
                }
            }
            return records.sort((a, b) => b.opened - a.opened);
        });
    }

    async get(id: string): Promise<ProjectRecord> {
        const record = ID.test(id) ? await stored(() => this.readRecord(id)) : "none";
        if (typeof record === "string") {
            throw new ZipError("unknown-project");
        }
        return record;
    }

    /** What was kept about where the project's files came from, as it was written; null if nothing was */
    async origin(id: string): Promise<unknown> {
        await this.get(id);
        return stored(async () => {
            try {
                const file = await (await this.root.getDirectoryHandle(id)).getFileHandle(ORIGIN);
                return JSON.parse(await (await file.getFile()).text()) as unknown;
            } catch (error) {
                if (isNotFound(error) || error instanceof SyntaxError) {
                    return null;
                }
                throw error;
            }
        });
    }

    /**
     * The project made from, or last saved as, a zip with this contents hash. It
     * may be different by now: see `holdsContents`. One that is not is preferred.
     */
    async findByHash(hash: string): Promise<ProjectRecord | null> {
        const records = await this.list();
        return records.find((record) => holdsContents(record, hash)) ??
            records.find((record) => record.hashSaved === hash) ??
            records.find((record) => record.hashOpened === hash) ?? null;
    }

    /** The folder with the project's files. Whoever changes something in it calls `markChanged`. */
    async folder(id: string): Promise<FileSystemDirectoryHandle> {
        await this.get(id);
        return stored(async () => (await this.root.getDirectoryHandle(id)).getDirectoryHandle(FILES));
    }

    /** The project's files, sorted; each is read when it is asked for. */
    async files(id: string): Promise<ProjectFile[]> {
        const root = await this.folder(id);
        return stored(async () => {
            const found: ProjectFile[] = [];
            const queue: [FileSystemDirectoryHandle, string][] = [[root, ""]];
            for (const [folder, prefix] of queue) {
                for await (const entry of folder.values()) {
                    const path = prefix + entry.name;
                    if (entry.kind === "directory") {
                        queue.push([entry, path + "/"]);
                    } else if (!isLeftOut(path)) {
                        found.push({
                            path,
                            read: () => stored(async () => new Uint8Array(await (await entry.getFile()).arrayBuffer()))
                        });
                    }
                }
            }
            return sortFiles(found);
        });
    }

    /**
     * Makes the zip again. When the user has it, pass `hash` and `revision` to
     * `recordSaved`; a change made in the meantime then still counts as one.
     * `watch` can put something around the reading of each file.
     */
    async makeZip(id: string, watch = (files: ProjectFile[]) => files): Promise<MadeZip & { revision: number }> {
        // Before the files are read, not after
        const { revision } = await this.get(id);
        return { ...await writeZip(watch(await this.files(id))), revision };
    }

    /**
     * Notes a change of the project's files. Call it before writing, so that a
     * crash cannot hide the change, and after, so that a zip made in between
     * does not count as having it.
     */
    markChanged(id: string): Promise<ProjectRecord> {
        return this.update(id, (record) => {
            // Asked of the record as it is now: another tab may have made the project read only
            if (isReadOnly(record)) {
                throw new ZipError("read-only");
            }
            return { revision: record.revision + 1, changed: Date.now() };
        });
    }

    /**
     * Makes the project read only, or lets it be changed again. While it is read only `markChanged` rejects with a
     * `ZipError` "read-only", so that nobody who keeps to the rule there changes a file. The record itself is still
     * written: by this, and by `recordSaved`.
     */
    setReadOnly(id: string, on: boolean): Promise<ProjectRecord> {
        return this.locked(id, async () => {
            const { readOnly, ...rest } = await this.get(id);
            const next: ProjectRecord = on ? { ...rest, readOnly: true } : rest;
            await this.writeRecord(next);
            return next;
        });
    }

    /**
     * Notes that the project has been opened. Resolves to the record without the note if this call took it away,
     * which happens once for a project, whatever the number of tabs; to null if it was not there. Like `setReadOnly`
     * it writes the record of a read-only project too: nothing of its files is changed.
     */
    endFirstOpening(id: string): Promise<ProjectRecord | null> {
        return this.locked(id, async () => {
            const { firstOpening, ...rest } = await this.get(id);
            if (firstOpening !== true) {
                return null;
            }
            await this.writeRecord(rest);
            return rest;
        });
    }

    /** `toFile`: jZed has written the zip to a file, which is the project's zip from now on */
    recordSaved(id: string, made: { readonly hash: string; readonly revision: number }, toFile: boolean): Promise<ProjectRecord> {
        return this.update(id, ({ hasZip }) => ({ hashSaved: made.hash, savedRevision: made.revision, saved: Date.now(), hasZip: hasZip || toFile }));
    }

    /** Removes the project and all its files. Nothing happens if there is none. */
    async delete(id: string): Promise<void> {
        if (ID.test(id)) {
            await this.locked(id, () => this.remove(id));
        }
    }

    /**
     * Removes what interrupted unpacks and deletes have left, and returns how
     * many there were. An unpack that is going on, in any tab, holds its lock
     * and is passed over. So is a record that cannot be read: a later version
     * of jZed may have written it, and the files below it are the user's.
     */
    async cleanUp(): Promise<number> {
        let removed = 0;
        for (const id of await stored(() => this.ids())) {
            await this.locked(id, async () => {
                if (await this.readRecord(id) === "none") {
                    await this.remove(id);
                    removed++;
                }
            }, true);
        }
        return removed;
    }

    /** True if there is nothing at all, not even a leftover or a record that cannot be read */
    async isEmpty(): Promise<boolean> {
        return (await stored(() => this.ids())).length === 0;
    }

    private async ids(): Promise<string[]> {
        const ids: string[] = [];
        for await (const entry of this.root.values()) {
            if (entry.kind === "directory" && ID.test(entry.name)) {
                ids.push(entry.name);
            }
        }
        return ids;
    }

    /** "none": there is no record, or one that was created and never written */
    private async readRecord(id: string): Promise<ProjectRecord | "none" | "unreadable"> {
        let text: string;
        try {
            const file = await (await this.root.getDirectoryHandle(id)).getFileHandle(RECORD);
            text = await (await file.getFile()).text();
        } catch (error) {
            if (isNotFound(error)) {
                return "none";
            }
            throw error;
        }
        if (text === "") {
            return "none";
        }
        try {
            return readStored(JSON.parse(text), id) ?? "unreadable";
        } catch {
            return "unreadable";
        }
    }

    private async writeRecord(record: ProjectRecord): Promise<void> {
        const project = await this.root.getDirectoryHandle(record.id);
        await writeFile(project, RECORD, new TextEncoder().encode(JSON.stringify(toStored(record))));
    }

    private update(id: string, change: (record: ProjectRecord) => Partial<ProjectRecord>): Promise<ProjectRecord> {
        return this.locked(id, async () => {
            const record = await this.get(id);
            const next = { ...record, ...change(record) };
            await this.writeRecord(next);
            return next;
        });
    }

    /** The record first: from then on it is no project, even if the rest is interrupted */
    private async remove(id: string): Promise<void> {
        try {
            const project = await this.root.getDirectoryHandle(id);
            await project.removeEntry(RECORD).catch((error: unknown) => {
                if (!isNotFound(error)) {
                    throw error;
                }
            });
            await this.root.removeEntry(id, { recursive: true });
        } catch (error) {
            if (!isNotFound(error)) {
                throw error;
            }
        }
    }

    /** Runs `action` while no other tab works on the project. `skip`: not at all if one does */
    private locked<T>(id: string, action: () => Promise<T>, skip = false): Promise<T> {
        return stored(() => this.locks.request("jzed-zip-project:" + id, skip ? { ifAvailable: true } : {},
            (lock) => lock === null ? Promise.resolve(undefined as T) : action()));
    }
}
