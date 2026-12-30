/** Project paths (`/dir/file.txt`) as the local folder backend takes them. */
import type { FsPath } from "../../types/fs";
import { FsError } from "./fs_error.ts";

/**
 * The names along `path`. Rejects anything that is not the path of a file
 * inside the project: `.` and `..` segments, backslashes, and a trailing slash.
 */
export function splitPath(path: FsPath): string[] {
    const parts = path.split("/");
    if (parts[0] === "") {
        parts.shift();
    }
    if (parts.length === 0 || parts.some((part) => part === "" || part === "." || part === ".." || /[\\\0]/.test(part))) {
        throw new FsError("io", path, "Not a file path: " + path);
    }
    return parts;
}

/** Equal for names that a case-insensitive filesystem treats as one */
export function foldPath(path: FsPath): string {
    return path.normalize("NFC").toLowerCase();
}
