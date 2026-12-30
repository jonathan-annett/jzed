/**
 * What a holder needs from the place where the files are. The editor's file
 * systems are fitted to it by `app/js/fs/session_host_folder.ts`; this library knows
 * none of them. All paths are relative, as in the session.
 *
 * Of an error only `code` counts, as `FsError` has it: `conflict` if the file is
 * not what was expected, so that nothing was written, and `permission` if access is
 * not allowed now. Its message is never passed on: it can say where the folder is.
 */

export type FoundFile =
    /** `text` is without a byte order mark. `version` is at most as new as what was read */
    | { state: "text"; text: string; bytes: number; version: string }
    /** It certainly does not exist */
    | { state: "missing" }
    | { state: "too-large"; version: string }
    | { state: "not-text"; version: string };

export interface HostFolder {
    /**
     * Why the folder as a whole may not be shared now, or null. Asked before it is
     * held and before every use of it; a reason ends the holding at once.
     */
    refusal(): Promise<"has-extensions" | null>;
    /**
     * Why a path is closed to everybody in a session, or null. Asked for every path,
     * whoever names it, before anything is listed, read or written.
     */
    closed(path: string): string | null;
    /** All files, without directories. Closed ones may be in it */
    list(): Promise<string[]>;
    /** In bytes, without reading the file */
    size(path: string): Promise<number>;
    /** Another text whenever the file changes; null if it certainly does not exist */
    version(path: string): Promise<string | null>;
    read(path: string, maxBytes: number): Promise<FoundFile>;
    /**
     * Writes only if the file still has the text `expected`, or, without it, only if
     * there is no such file or it has `text` already. Keeps a byte order mark. Else `conflict`.
     */
    write(path: string, text: string, expected: string | undefined): Promise<void>;
    /** `mine` with what changed from `base` to `theirs`, or null if that cannot be done without guessing */
    merge(base: string, mine: string, theirs: string): string | null;
}

export function failedWith(error: unknown, code: "conflict" | "permission"): boolean {
    return (error as { code?: unknown } | null)?.code === code;
}
