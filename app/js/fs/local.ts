/**
 * The `local:` filesystem: a folder on this device, through the File System
 * Access API.
 *
 * Nothing is written over content that has not been read. Every write reads
 * the file, writes the new content to the temporary file that
 * `createWritable()` provides, reads the file once more, and only if it is
 * still the same lets `close()` swap the new content in. The API has no
 * compare-and-swap, so a change made by another program between that last read
 * and the end of `close()` is still overwritten. That is the whole remaining
 * window.
 *
 * The permission check and the handling of handles follow aceedit's
 * `src/client/fs/fsa.ts`; the rule of a `base` record per file, never writing
 * over a file without one, follows its `syncFile` in `workspace.ts`.
 *
 * The editor state file `/.zedstate` is kept in this browser, so that opening
 * a folder does not add files to it.
 */
import type {
    FileStat,
    FileSystemBackend,
    FileWatcher,
    FsCapabilities,
    FsPath,
    LineChange,
    RecoveryStore,
    WatchEventKind,
    WriteOptions
} from "../../types/fs";
import { FsError } from "./fs_error.ts";
import { mergeLines } from "./merge.ts";
import { foldPath, splitPath } from "./paths.ts";
import { walk, type WalkDirectory, type WalkOptions } from "./walk.ts";

/** Largest file that is opened as text: more would stall a slow machine */
export const MAX_TEXT_BYTES = 20 * 1024 * 1024;
/** The editor's state file, which is not kept in the folder */
export const STATE_PATH = "/.zedstate";

/** What was last read from or written to a file */
export interface BaseRecord {
    size: number;
    modified: number;
    /** SHA-256 of the content */
    digest: string;
}

/** Something outside the editor that the user has to be told */
export type Trouble = "permission" | "disconnected" | "truncated" | "recovered";

/** What `LocalFs` needs besides the folder */
export interface LocalFsEnvironment {
    /** Where `/.zedstate` is kept */
    state: {
        read(): Promise<string | undefined>;
        write(json: string): Promise<void>;
    };
    recovery?: RecoveryStore;
    report?(trouble: Trouble): void;
    /**
     * Told before the folder is changed, and again after it. Nothing is changed
     * if it rejects the first time
     */
    changing?(): Promise<void>;
    /**
     * The sentence for the user while nothing in the folder may be changed, or null. Asked before every write,
     * delete and rename, which then rejects with `FsError` "read-only". The editor's state is not in the folder
     */
    readOnly?(): string | null;
    /** How often open files are looked at, in milliseconds */
    pollInterval?: number;
    /** Limits of the file listing */
    limits?: Pick<WalkOptions, "maxFiles" | "maxEntries">;
}

interface Disk {
    bytes: Uint8Array<ArrayBuffer>;
    file: File;
}

const encoder = new TextEncoder();
// Strict, and drops a byte order mark
const decoder = new TextDecoder("utf-8", { fatal: true });

function decode(bytes: Uint8Array): string | null {
    try {
        return decoder.decode(bytes);
    } catch {
        return null;
    }
}

function hasBom(bytes: Uint8Array): boolean {
    return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
            return false;
        }
    }
    return true;
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function version(file: File): string {
    return file.lastModified + ":" + file.size;
}

function errorName(error: unknown): string {
    return (error as { name?: string } | null)?.name ?? "";
}

function binaryString(bytes: Uint8Array): string {
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += 8192) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
    }
    return chunks.join("");
}

function bytesOfBinaryString(text: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

/** The backend for one folder */
export class LocalFs implements FileSystemBackend {
    readonly recovery?: RecoveryStore;
    /** Set by whoever knows what this folder does not do now: sharing it, and a browser project that is read only */
    declare refuses?: NonNullable<FileSystemBackend["refuses"]>;
    /** Set by a browser project that was fetched or unpacked and not opened yet */
    declare firstOpening?: NonNullable<FileSystemBackend["firstOpening"]>;
    private readonly root: FileSystemDirectoryHandle;
    private readonly environment: LocalFsEnvironment;
    private readonly bases = new Map<FsPath, BaseRecord>();
    // Reads and writes of one file happen one at a time
    private readonly tails = new Map<FsPath, Promise<unknown>>();

    private readonly watchers = new Map<FsPath, Set<FileWatcher>>();
    private readonly tags = new Map<FsPath, string>();
    private readonly missing = new Map<FsPath, number>();
    private timer: ReturnType<typeof setInterval> | undefined;
    private polling = false;

    private walking: Promise<FsPath[]> | undefined;
    private found: FsPath[] = [];
    private listed: { files: Set<FsPath>; at: number; took: number } | undefined;
    private listListener: ((files: FsPath[]) => void) | undefined;

    constructor(root: FileSystemDirectoryHandle, environment: LocalFsEnvironment) {
        this.root = root;
        this.environment = environment;
        if (environment.recovery) {
            this.recovery = environment.recovery;
        }
        if (typeof document !== "undefined") {
            const back = () => {
                if (!document.hidden) {
                    void this.poll();
                    void this.refreshList();
                }
            };
            document.addEventListener("visibilitychange", back);
            window.addEventListener("focus", back);
        }
    }

    // ---- paths, handles and errors -----------------------------------------

    private async directory(parts: string[], create: boolean): Promise<FileSystemDirectoryHandle> {
        let directory = this.root;
        for (const part of parts) {
            directory = await directory.getDirectoryHandle(part, { create });
        }
        return directory;
    }

    private async handle(path: FsPath, create: boolean): Promise<FileSystemFileHandle> {
        const parts = splitPath(path);
        const name = parts.pop()!;
        return (await this.directory(parts, create)).getFileHandle(name, { create });
    }

    private async rootReachable(): Promise<boolean> {
        try {
            await this.root.values()[Symbol.asyncIterator]().next();
            return true;
        } catch (error) {
            return errorName(error) !== "NotFoundError";
        }
    }

    /**
     * What to reject with: 404 only if the file is known not to exist, which
     * takes a folder that can still be read.
     */
    private async failure(path: FsPath, error: unknown): Promise<FsError | 404> {
        if (error instanceof FsError || error === 404) {
            return error;
        }
        const name = errorName(error);
        const detail = (error as Error | null)?.message ?? String(error);
        const options = { cause: error };
        if (name === "NotFoundError") {
            if (await this.rootReachable()) {
                return 404;
            }
            this.environment.report?.("disconnected");
            return new FsError("disconnected", path, "The folder can no longer be found", options);
        }
        if (name === "NotAllowedError" || name === "SecurityError") {
            this.environment.report?.("permission");
            return new FsError("permission", path, "Access to the folder has not been allowed", options);
        }
        return new FsError("io", path, (name ? name + ": " : "") + detail, options);
    }

    /** The file's content, or null if it certainly does not exist */
    private async disk(path: FsPath, limit = Infinity): Promise<Disk | null> {
        try {
            const file = await (await this.handle(path, false)).getFile();
            // Before reading it into memory
            if (file.size > limit) {
                throw new FsError("too-large", path, "The file is too large to open");
            }
            return { file, bytes: new Uint8Array(await file.arrayBuffer()) };
        } catch (error) {
            const failure = await this.failure(path, error);
            if (failure === 404) {
                return null;
            }
            throw failure;
        }
    }

    private inTurn<T>(path: FsPath, task: () => Promise<T>): Promise<T> {
        const result = (this.tails.get(path) ?? Promise.resolve()).then(task);
        const tail = result.then(
            () => {},
            () => {}
        );
        this.tails.set(path, tail);
        void tail.then(() => {
            if (this.tails.get(path) === tail) {
                this.tails.delete(path);
            }
        });
        return result;
    }

    private async record(path: FsPath, disk: Disk): Promise<void> {
        this.bases.set(path, {
            size: disk.file.size,
            modified: disk.file.lastModified,
            digest: await digest(disk.bytes)
        });
    }

    /** What was last read from or written to `path` */
    baseOf(path: FsPath): BaseRecord | undefined {
        return this.bases.get(path);
    }

    // ---- reading ------------------------------------------------------------

    private read(path: FsPath, limit: number): Promise<Disk> {
        return this.inTurn(path, async () => {
            const disk = await this.disk(path, limit);
            if (!disk) {
                throw 404;
            }
            // Only the first: a later read by somebody else (a search) must not
            // hide a change from the watcher of the open document
            if (!this.tags.has(path)) {
                this.tags.set(path, version(disk.file));
            }
            return disk;
        });
    }

    async readBytes(path: FsPath): Promise<Uint8Array<ArrayBuffer>> {
        const disk = await this.read(path, Infinity);
        await this.record(path, disk);
        return disk.bytes;
    }

    async readFile(path: FsPath, binary?: boolean): Promise<string> {
        if (path === STATE_PATH) {
            const json = await this.environment.state.read();
            if (json === undefined) {
                throw 404;
            }
            return json;
        }
        if (binary) {
            return binaryString(await this.readBytes(path));
        }
        const disk = await this.read(path, MAX_TEXT_BYTES);
        const text = decode(disk.bytes);
        if (text === null) {
            throw new FsError("unsupported", path, "Not UTF-8 text");
        }
        await this.record(path, disk);
        return text;
    }

    /**
     * The file, without a record that the editor has seen it: nothing here may
     * touch `bases` or `tags`. A `File` refers to the disk and is read by
     * whoever uses it.
     */
    async openFile(path: FsPath): Promise<File> {
        if (path === STATE_PATH) {
            throw 404;
        }
        // A new file is empty until it has been written. Not in turn itself: the
        // watcher passes over files that are busy, and many requests would keep it so
        await this.tails.get(path);
        try {
            return await (await this.handle(path, false)).getFile();
        } catch (error) {
            // A folder, or a name that no file can have
            if (["TypeMismatchError", "TypeError"].includes(errorName(error))) {
                throw 404;
            }
            throw await this.failure(path, error);
        }
    }

    async stat(path: FsPath): Promise<FileStat> {
        const parts = splitPath(path);
        const name = parts.pop()!;
        try {
            const parent = await this.directory(parts, false);
            try {
                const file = await (await parent.getFileHandle(name)).getFile();
                return { kind: "file", size: file.size, modified: file.lastModified, version: version(file) };
            } catch (error) {
                if (errorName(error) !== "TypeMismatchError") {
                    throw error;
                }
                await parent.getDirectoryHandle(name);
                return { kind: "directory", size: 0, modified: 0, version: "directory" };
            }
        } catch (error) {
            throw await this.failure(path, error);
        }
    }

    // ---- writing ------------------------------------------------------------

    /** Throws if the folder is read only now: before anything is looked at, so that this is what is said */
    private mayChange(path: FsPath): void {
        const reason = this.environment.readOnly?.();
        if (reason) {
            throw new FsError("read-only", path, reason);
        }
    }

    /**
     * The one way anything is written. `allowed` is asked about the content
     * that is there (null if there is none); the same content is required to be
     * there still when the new content is about to replace it.
     */
    private put(
        path: FsPath,
        data: Uint8Array<ArrayBuffer>,
        options: {
            allowed(disk: Disk | null): boolean | Promise<boolean>;
            /** Keep a byte order mark that the file has */
            text?: boolean;
            /** The editor's own save: its watcher is not told */
            own?: boolean;
        }
    ): Promise<void> {
        return this.inTurn(path, async () => {
            this.mayChange(path);
            const before = await this.disk(path);
            if (!(await options.allowed(before))) {
                throw new FsError("conflict", path, "The file has changed on disk");
            }
            const bytes =
                options.text && before && hasBom(before.bytes) && !hasBom(data)
                    ? new Uint8Array([0xef, 0xbb, 0xbf, ...data])
                    : new Uint8Array(data);
            if (!before || !equalBytes(before.bytes, bytes)) {
                await this.changing(path, () => {
                    // It may have become so while the file was read
                    this.mayChange(path);
                    return this.replace(path, bytes, before);
                });
            }
            const after = await this.disk(path);
            if (!after) {
                throw new FsError("io", path, "The file is gone right after writing it");
            }
            this.bases.set(path, { size: after.file.size, modified: after.file.lastModified, digest: await digest(bytes) });
            // If it already differs again, leave the watcher to notice
            if (options.own && equalBytes(after.bytes, bytes)) {
                this.tags.set(path, version(after.file));
                this.missing.delete(path);
            }
        });
    }

    private async changing(path: FsPath, change: () => Promise<void>): Promise<void> {
        const tell = async () => {
            try {
                await this.environment.changing?.();
            } catch (error) {
                throw await this.failure(path, error);
            }
        };
        await tell();
        await change();
        await tell();
    }

    private async replace(path: FsPath, bytes: Uint8Array<ArrayBuffer>, before: Disk | null): Promise<void> {
        let handle: FileSystemFileHandle | undefined;
        try {
            handle = await this.handle(path, true);
            const writable = await handle.createWritable();
            try {
                await writable.write(bytes);
                // The last look, as close to the swap as the API allows
                const now = new Uint8Array(await (await handle.getFile()).arrayBuffer());
                if (before ? !equalBytes(now, before.bytes) : now.length > 0) {
                    throw new FsError("conflict", path, "The file changed on disk while it was being written");
                }
                await writable.close();
            } catch (error) {
                // The file keeps its old content
                await writable.abort().catch(() => {});
                throw error;
            }
        } catch (error) {
            // Asking for a new file creates it empty: do not leave that behind
            if (!before && handle) {
                await this.removeIfEmpty(path, handle);
            }
            throw await this.failure(path, error);
        }
    }

    private async removeIfEmpty(path: FsPath, handle: FileSystemFileHandle): Promise<void> {
        try {
            if ((await handle.getFile()).size === 0) {
                const parts = splitPath(path);
                const name = parts.pop()!;
                await (await this.directory(parts, false)).removeEntry(name);
            }
        } catch {
            // The failure of the write is what gets reported
        }
    }

    // True if `disk` is what was last read from or written to `path`
    private async unchanged(path: FsPath, disk: Disk): Promise<boolean> {
        const base = this.bases.get(path);
        return !!base && base.digest === (await digest(disk.bytes));
    }

    /** Creates a file, or replaces one whose content has been seen */
    async writeFile(path: FsPath, content: string, binary?: boolean): Promise<void> {
        if (path === STATE_PATH) {
            return this.environment.state.write(content);
        }
        const data = binary ? bytesOfBinaryString(content) : encoder.encode(content);
        return this.put(path, data, {
            text: !binary,
            allowed: async (disk) => !disk || equalBytes(disk.bytes, data) || this.unchanged(path, disk)
        });
    }

    async writeChecked(path: FsPath, content: string, expected: string | undefined): Promise<void> {
        if (path === STATE_PATH) {
            return this.environment.state.write(content);
        }
        return this.put(path, encoder.encode(content), {
            text: true,
            own: true,
            allowed: (disk) => {
                if (!disk) {
                    return true;
                }
                const text = decode(disk.bytes);
                return text !== null && (text === content || text === expected);
            }
        });
    }

    async writeBytes(path: FsPath, data: Uint8Array, options: WriteOptions = {}): Promise<void> {
        return this.put(path, new Uint8Array(data), {
            allowed: async (disk) => {
                if (options.ifAbsent) {
                    return !disk;
                }
                if (options.ifVersion !== undefined) {
                    return !!disk && version(disk.file) === options.ifVersion;
                }
                return !disk || equalBytes(disk.bytes, data) || this.unchanged(path, disk);
            }
        });
    }

    /**
     * Deletes a file. One that has been read and has changed since is kept, and
     * the call rejects with "conflict". Folders left empty are kept.
     */
    deleteFile(path: FsPath): Promise<void> {
        return this.inTurn(path, async () => {
            this.mayChange(path);
            const disk = await this.disk(path);
            if (disk) {
                if (this.bases.has(path) && !(await this.unchanged(path, disk))) {
                    throw new FsError("conflict", path, "The file has changed on disk, so it was not deleted");
                }
                const parts = splitPath(path);
                const name = parts.pop()!;
                try {
                    await this.changing(path, async () => (await this.directory(parts, false)).removeEntry(name));
                } catch (error) {
                    const failure = await this.failure(path, error);
                    if (failure !== 404) {
                        throw failure;
                    }
                }
            }
            this.bases.delete(path);
            this.tags.delete(path);
        });
    }

    async isSameFile(a: FsPath, b: FsPath): Promise<boolean> {
        if (a === b) {
            return true;
        }
        if (foldPath(a) !== foldPath(b)) {
            return false;
        }
        try {
            await this.handle(b, false);
        } catch {
            return false;
        }
        // It can be opened under this name; if the name is not listed, the disk
        // does not tell the two spellings apart
        let directory = this.root;
        const parts = splitPath(b);
        for (let i = 0; i < parts.length; i++) {
            let listed = false;
            for await (const name of directory.keys()) {
                if (name === parts[i]) {
                    listed = true;
                    break;
                }
            }
            if (!listed) {
                return true;
            }
            if (i < parts.length - 1) {
                directory = await directory.getDirectoryHandle(parts[i]!);
            }
        }
        return false;
    }

    /**
     * Copies the bytes to the new name, and removes the old one only if it
     * still holds what was copied. A failure in between leaves both.
     */
    async rename(from: FsPath, to: FsPath, options: { overwrite?: boolean } = {}): Promise<void> {
        if (from === to) {
            return;
        }
        this.mayChange(from);
        if (await this.isSameFile(from, to)) {
            throw new FsError("unsupported", to, "The disk does not tell these two names apart");
        }
        const data = await this.readBytes(from);
        await this.put(to, data, {
            allowed: (disk) => {
                if (disk && !options.overwrite) {
                    throw new FsError("exists", to, "There is already a file with that name");
                }
                return true;
            }
        });
        await this.deleteFile(from);
    }

    // ---- listing ------------------------------------------------------------

    private walkFolder(): Promise<FsPath[]> {
        this.walking ??= (async () => {
            const started = Date.now();
            this.found = [];
            try {
                const result = await walk(this.root as unknown as WalkDirectory, {
                    ...this.environment.limits,
                    onFile: (path) => {
                        if (path !== STATE_PATH) {
                            this.found.push(path);
                        }
                    }
                });
                if (result.unreadable.length > 0) {
                    console.warn("Folders that could not be read are not listed:", result.unreadable);
                }
                if (result.truncated) {
                    this.environment.report?.("truncated");
                }
                const files = result.files.filter((path) => path !== STATE_PATH);
                this.listed = { files: new Set(files), at: Date.now(), took: Date.now() - started };
                return files;
            } catch (error) {
                const failure = await this.failure("/", error);
                // The folder itself is missing: that is not "no such file"
                throw failure === 404 ? new FsError("disconnected", "/", "The folder can no longer be found") : failure;
            } finally {
                this.walking = undefined;
            }
        })();
        return this.walking;
    }

    async listFiles(): Promise<FsPath[]> {
        return (await this.walkFolder()).slice();
    }

    async listFilesSoon(budget: number, complete: (files: FsPath[]) => void): Promise<FsPath[]> {
        const whole = this.walkFolder();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tooLong = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), budget)));
        let first: FsPath[] | null;
        try {
            first = await Promise.race([whole, tooLong]);
        } catch (error) {
            // The user has been told; an empty list lets the editor start
            console.warn("Could not list the folder", error);
            return [];
        } finally {
            clearTimeout(timer);
        }
        if (first) {
            return first.slice();
        }
        void whole.then(
            (files) => complete(files.slice()),
            (error: unknown) => console.error("Could not list the folder", error)
        );
        return this.found.slice();
    }

    watchFileList(listener: (files: FsPath[]) => void): void {
        this.listListener = listener;
    }

    // Looks for new and removed files when the user comes back to the editor,
    // unless walking the folder is slow enough to be felt
    private async refreshList(): Promise<void> {
        const last = this.listed;
        if (!this.listListener || !last || this.walking || last.took > 2000) {
            return;
        }
        if (Date.now() - last.at < Math.max(10_000, last.took * 30)) {
            return;
        }
        try {
            const files = await this.listFiles();
            if (files.length !== last.files.size || files.some((path) => !last.files.has(path))) {
                this.listListener(files);
            }
        } catch (error) {
            console.warn("Could not refresh the file list", error);
        }
    }

    // ---- watching -----------------------------------------------------------

    watchFile(path: FsPath, callback: FileWatcher): void {
        if (path === STATE_PATH) {
            return;
        }
        let callbacks = this.watchers.get(path);
        if (!callbacks) {
            this.watchers.set(path, (callbacks = new Set()));
        }
        callbacks.add(callback);
        this.timer ??= setInterval(() => void this.poll(), this.environment.pollInterval ?? 2000);
    }

    unwatchFile(path: FsPath, callback: FileWatcher): void {
        const callbacks = this.watchers.get(path);
        callbacks?.delete(callback);
        if (callbacks && callbacks.size === 0) {
            this.watchers.delete(path);
        }
        if (this.watchers.size === 0) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
    }

    private notify(path: FsPath, kind: WatchEventKind): FileWatcher[] {
        const callbacks = [...(this.watchers.get(path) ?? [])];
        callbacks.forEach((callback) => callback(path, kind));
        return callbacks;
    }

    /**
     * Looks at the size and time of each watched file (those on screen). Does
     * nothing while the page is hidden; coming back looks at once.
     */
    async poll(): Promise<void> {
        if (this.polling || (typeof document !== "undefined" && document.hidden)) {
            return;
        }
        this.polling = true;
        try {
            for (const path of [...this.watchers.keys()]) {
                // Being read or written: look next time
                if (!this.tails.has(path)) {
                    await this.look(path);
                }
            }
        } finally {
            this.polling = false;
        }
    }

    private async look(path: FsPath): Promise<void> {
        try {
            const tag = await this.getCacheTag(path);
            this.missing.delete(path);
            // A write may have started meanwhile: what was seen is then stale
            if (!this.tails.has(path) && this.tags.get(path) !== tag) {
                this.tags.set(path, tag);
                this.notify(path, "changed");
            }
        } catch (error) {
            if (error !== 404) {
                // Reported by `failure`; the file is looked at again later
                return;
            }
            // Some programs save by removing and recreating: ask twice
            const times = (this.missing.get(path) ?? 0) + 1;
            this.missing.set(path, times);
            if (times < 2) {
                return;
            }
            this.missing.delete(path);
            this.tags.delete(path);
            this.notify(path, "deleted").forEach((callback) => this.unwatchFile(path, callback));
        }
    }

    async getCacheTag(path: FsPath): Promise<string> {
        try {
            return version(await (await this.handle(path, false)).getFile());
        } catch (error) {
            throw await this.failure(path, error);
        }
    }

    // ---- the rest of the contract --------------------------------------------

    merge(base: string, mine: string, theirs: string): LineChange | null | "conflict" {
        return mergeLines(base, mine, theirs);
    }

    getCapabilities(): FsCapabilities {
        return {};
    }

    /** Asks for access again. Must be called from a click or key press. */
    async requestAccess(): Promise<boolean> {
        return (await this.root.requestPermission?.({ mode: "readwrite" })) !== "denied";
    }
}
