/**
 * What GitHub sends about a repository, read as if a stranger had sent it: the
 * id of a commit, and the list of the files in it. Nothing is fetched here.
 *
 * Paths go through the same rules as the entries of a zip (`paths.ts`).
 */
import { checkPath, isLeftOut, PathCheck, sortFiles } from "./paths.ts";
import { ZIP_LIMITS, type ZipLimits } from "./read.ts";
import { GithubError, pathChecked } from "./github_errors.ts";

/** The same limits as for a zip: most files, and most bytes of all files together */
export const GITHUB_LIMITS: ZipLimits = ZIP_LIMITS;

/** More entries than GitHub puts in one list: such a list is not read at all */
const MAX_ENTRIES = 200_000;

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The id of a commit: 40 hex digits, or 64 in a repository that uses SHA-256. Throws for anything else */
export function vetCommit(text: string): string {
    const id = text.trim();
    if (!COMMIT.test(id)) {
        throw new GithubError("bad-answer");
    }
    return id;
}

/** What GitHub says of a repository that was asked for with a token */
export interface Access {
    readonly private: boolean;
    /** Whether GitHub says that it may be written to. Only what was said when it was fetched: a hint, nothing to rely on */
    readonly canPush: boolean;
}

/** The answer about a repository: only whether it is private, and whether it may be written to, are taken from it */
export function vetAccess(answer: unknown): Access {
    if (!isObject(answer) || typeof answer.private !== "boolean") {
        throw new GithubError("bad-answer");
    }
    const { permissions } = answer;
    if (permissions !== undefined && (!isObject(permissions) || permissions.push !== undefined && typeof permissions.push !== "boolean")) {
        throw new GithubError("bad-answer");
    }
    return { private: answer.private, canPush: permissions?.push === true };
}

/** One file of the commit */
export interface ListedFile {
    readonly path: string;
    /** The id of the file's content in git (its "blob") */
    readonly sha: string;
    /** In bytes, as the list states it: not to be believed */
    readonly size: number;
    /** Whether git has it as a program that can be run */
    readonly executable: boolean;
}

/** Something that is in the repository and not in the project */
export interface LeftOut {
    readonly path: string;
    /** `reserved`: a name that jZed keeps out of every browser project */
    readonly kind: "link" | "submodule" | "reserved";
}

export interface Listing {
    /** Sorted as in a zip */
    readonly files: ListedFile[];
    readonly leftOut: LeftOut[];
    /** All files together, as the list states them */
    readonly bytes: number;
}

type Fields = { readonly [name: string]: unknown };
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

const number = (value: number) => value.toLocaleString("en");

/**
 * Checks the list of a commit's files: its shape, every path, what kind of
 * thing each entry is, and the limits, going by the sizes that it states.
 * `idLength`: of the commit's id, which the ids of the files must have, too.
 */
export function vetListing(answer: unknown, idLength: number, limits: ZipLimits = GITHUB_LIMITS): Listing {
    if (!isObject(answer) || !Array.isArray(answer.tree) || typeof answer.truncated !== "boolean") {
        throw new GithubError("bad-answer");
    }
    if (answer.truncated) {
        throw new GithubError("truncated");
    }
    if (answer.tree.length > MAX_ENTRIES) {
        throw new GithubError("too-many-files");
    }
    const paths = new PathCheck();
    const files: ListedFile[] = [];
    const leftOut: LeftOut[] = [];
    let bytes = 0;
    for (const entry of answer.tree as unknown[]) {
        if (!isObject(entry) || typeof entry.path !== "string" || typeof entry.mode !== "string" || typeof entry.type !== "string" ||
            typeof entry.sha !== "string" || entry.sha.length !== idLength || !COMMIT.test(entry.sha)) {
            throw new GithubError("bad-answer");
        }
        const { path, mode, type, sha } = entry;
        if (mode === "040000" && type === "tree") {
            pathChecked(() => paths.addFolder(path));
        } else if (mode === "120000" && type === "blob") {
            pathChecked(() => checkPath(path));
            leftOut.push({ path, kind: "link" });
        } else if (mode === "160000" && type === "commit") {
            pathChecked(() => checkPath(path));
            leftOut.push({ path, kind: "submodule" });
        } else if ((mode === "100644" || mode === "100755") && type === "blob") {
            const { size } = entry;
            if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
                throw new GithubError("bad-answer");
            }
            pathChecked(() => paths.addFile(path));
            if (isLeftOut(path)) {
                leftOut.push({ path, kind: "reserved" });
                continue;
            }
            if (files.push({ path, sha, size, executable: mode === "100755" }) > limits.files) {
                throw new GithubError("too-many-files", null, {
                    detail: `The repository has more than ${number(limits.files)} files, the most that jZed opens.`
                });
            }
            bytes += size;
        } else {
            throw new GithubError("special-file", path);
        }
    }
    if (bytes > limits.bytes) {
        throw new GithubError("too-large", null, {
            detail: `The repository's files are more than ${number(limits.bytes / 1e6)} MB together, the most that jZed opens.`
        });
    }
    return { files: sortFiles(files), leftOut, bytes };
}
