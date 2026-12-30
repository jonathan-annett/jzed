/**
 * The typed errors of the filesystem contract (see NOT FOUND in
 * `app/types/fs.ts`). "Not found" is deliberately not one of them: callers test
 * for the number `404`, and a backend rejects with it only when it knows that
 * the file does not exist.
 */
import type { FsErrorCode, FsPath } from "../../types/fs";

/** A failure other than "not found" */
export class FsError extends Error {
    /** What went wrong, for code to test */
    readonly code: FsErrorCode;
    /** The file concerned */
    readonly path: FsPath;

    constructor(code: FsErrorCode, path: FsPath, message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "FsError";
        this.code = code;
        this.path = path;
    }
}
