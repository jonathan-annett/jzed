/**
 * Lists the files of a directory handle. The breadth-first walk, the skipped
 * directories and the file limit follow aceedit's `walk` (`src/client/fs/fsa.ts`
 * and `text-detect.ts`). Unlike it, no file is opened (that costs a request per
 * file and only gave the size), and the number of entries looked at is bounded.
 */
import type { FsPath } from "../../types/fs";

/** Names of directories and files that are never listed */
export const SKIP_NAMES: ReadonlySet<string> = new Set([
    ".git", ".hg", ".svn", "node_modules", "__pycache__", ".venv", ".wrangler", ".DS_Store"
]);

/** Most files a listing holds */
export const MAX_FILES = 20_000;
/** Most entries (files and directories) a walk looks at */
export const MAX_ENTRIES = 100_000;

/** Chrome's temporary files of writes in progress */
function isSwapFile(name: string): boolean {
    return name.endsWith(".crswap");
}

/** Limits of one walk */
export interface WalkOptions {
    maxFiles?: number;
    maxEntries?: number;
    /** Receives files as they are found */
    onFile?: (path: FsPath) => void;
}

/** What a walk found */
export interface WalkResult {
    files: FsPath[];
    /** True if a limit stopped the walk: there are more files than listed */
    truncated: boolean;
    /** Directories that could not be read, and so are missing from `files` */
    unreadable: FsPath[];
}

/** The part of a directory handle that a walk uses */
export interface WalkDirectory {
    values(): AsyncIterable<{ readonly kind: "file" | "directory"; readonly name: string }>;
}

/**
 * All files below `root`, nearest first, so that a limit cuts off the deepest.
 * Rejects only if `root` itself cannot be read.
 */
export async function walk(root: WalkDirectory, options: WalkOptions = {}): Promise<WalkResult> {
    const maxFiles = options.maxFiles ?? MAX_FILES;
    const maxEntries = options.maxEntries ?? MAX_ENTRIES;
    const result: WalkResult = { files: [], truncated: false, unreadable: [] };
    const queue: [WalkDirectory, string][] = [[root, "/"]];
    let entries = 0;
    // An index, not shift(): the queue can be long
    for (let next = 0; next < queue.length; next++) {
        const [directory, prefix] = queue[next]!;
        try {
            for await (const entry of directory.values()) {
                if (++entries > maxEntries) {
                    result.truncated = true;
                    return result;
                }
                if (SKIP_NAMES.has(entry.name)) {
                    continue;
                }
                if (entry.kind === "directory") {
                    queue.push([entry as unknown as WalkDirectory, prefix + entry.name + "/"]);
                } else if (!isSwapFile(entry.name)) {
                    if (result.files.length >= maxFiles) {
                        result.truncated = true;
                        return result;
                    }
                    result.files.push(prefix + entry.name);
                    options.onFile?.(prefix + entry.name);
                }
            }
        } catch (error) {
            if (directory === root) {
                throw error;
            }
            result.unreadable.push(prefix);
        }
    }
    return result;
}
