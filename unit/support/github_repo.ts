/**
 * A made-up repository as GitHub would answer for it: the id of its commit,
 * its list of files, and the files. For tests; nothing here asks GitHub.
 */
import { createHash } from "node:crypto";

export interface RepoEntry {
    readonly path: string;
    /** The content of a file */
    readonly data?: string | Uint8Array;
    /** `100644` if not given. `120000` is a link, `160000` a submodule */
    readonly mode?: string;
}

export const OWNER = "example-owner";
export const REPO = "example-repo";
export const COMMIT = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
export const API = "https://api.github.com";
export const RAW = "https://raw.githubusercontent.com";

export const bytesOf = (data: string | Uint8Array = "") => typeof data === "string" ? new TextEncoder().encode(data) : data;

/** The id that git gives to the content of a file */
export function blobSha(data: string | Uint8Array = ""): string {
    const bytes = bytesOf(data);
    return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

const ID = (text: string) => createHash("sha1").update(text).digest("hex");

/** The list of the commit's files, as `GET /git/trees/<commit>?recursive=1` answers: folders included */
export function treeOf(entries: readonly RepoEntry[], truncated = false) {
    const folders = new Set<string>();
    for (const { path } of entries) {
        const parts = path.split("/");
        for (let length = 1; length < parts.length; length++) {
            folders.add(parts.slice(0, length).join("/"));
        }
    }
    return {
        sha: ID("tree"),
        url: `${API}/repos/${OWNER}/${REPO}/git/trees/${ID("tree")}`,
        tree: [
            ...[...folders].map((path) => ({ path, mode: "040000", type: "tree", sha: ID("tree " + path) })),
            ...entries.map(({ path, data, mode = "100644" }) => mode === "160000" ? { path, mode, type: "commit", sha: ID("commit " + path) } :
                { path, mode, type: "blob", sha: blobSha(data), size: bytesOf(data).length })
        ].sort((a, b) => a.path < b.path ? -1 : 1),
        truncated
    };
}

export const SITE: RepoEntry[] = [
    { path: "README.md", data: "# Example\n" },
    { path: "src/main.js", data: "console.log('hello');\n" },
    { path: "src/naïve file #1.txt", data: "café\n" },
    { path: "empty.txt", data: "" }
];

export const SITE_WITH_MORE: RepoEntry[] = [
    ...SITE,
    { path: "latest", data: "README.md", mode: "120000" },
    { path: "vendor/lib", mode: "160000" }
];

export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/**
 * A made-up token of the shape that jZed takes, for tests of private
 * repositories. It is put together here from parts, so that no file of the
 * repository has a text of a token's shape in it. It is no token of GitHub.
 */
export const canaryToken = (mark = "CANARY") => ["github", "pat", `11TEST${mark}`.padEnd(22, "0"), `jZedTest${mark}NotARealToken`.padEnd(59, "0")].join("_");

/** A token of another kind, by its prefix (`p`: classic), as made-up as the one above */
export const otherToken = (kind: string) => "gh" + kind + "_" + "0".repeat(36);

/** What `GET /repos/<owner>/<repo>` answers, as far as jZed reads it */
export const aboutRepo = (isPrivate = true, push = false) =>
    ({ id: 1, name: REPO, full_name: `${OWNER}/${REPO}`, private: isPrivate, permissions: { admin: false, push, pull: true } });

export const ABOUT = `${API}/repos/${OWNER}/${REPO}`;
export const blob = (data: string | Uint8Array = "") => `${API}/repos/${OWNER}/${REPO}/git/blobs/${blobSha(data)}`;
