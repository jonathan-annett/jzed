/** GitHub's answers, read as a stranger's (app/js/zip/github_listing.ts), and what is said of a project's origin */
import { describe, expect, it } from "vitest";
import { GithubError } from "../app/js/zip/github_errors.ts";
import { GITHUB_LIMITS, vetCommit, vetListing } from "../app/js/zip/github_listing.ts";
import { describeSource, originOf, sourceOf } from "../app/js/zip/github_origin.ts";
import { blobSha, COMMIT, SITE, SITE_WITH_MORE, treeOf, type RepoEntry } from "./support/github_repo";

const SHA = "a".repeat(40);
const vet = (entries: readonly RepoEntry[], limits = GITHUB_LIMITS) => vetListing(treeOf(entries), 40, limits);
const code = (action: () => unknown) => {
    try {
        action();
    } catch (error) {
        return error instanceof GithubError ? error.code : String(error);
    }
    return "accepted";
};
const entry = (more: object) => ({ sha: SHA, truncated: false, tree: [{ path: "a", mode: "100644", type: "blob", sha: SHA, size: 1, ...more }] });

describe("the id of a commit", () => {
    it("is 40 or 64 hex digits, and nothing else", () => {
        expect(vetCommit(COMMIT)).toBe(COMMIT);
        expect(vetCommit(COMMIT + "\n")).toBe(COMMIT);
        expect(vetCommit("b".repeat(64))).toBe("b".repeat(64));
        for (const bad of ["", "main", COMMIT.slice(1), COMMIT + "0", COMMIT.toUpperCase(), "g".repeat(40), `{"sha":"${COMMIT}"}`, COMMIT + "\n" + COMMIT, "<html>", "b".repeat(63)]) {
            expect(code(() => vetCommit(bad)), bad).toBe("bad-answer");
        }
    });
});

describe("the list of a commit's files", () => {
    it("gives the files, sorted, with the id and the size of each", () => {
        const { files, leftOut, bytes } = vet(SITE);
        expect(files.map(({ path }) => path)).toEqual(["README.md", "empty.txt", "src/main.js", "src/naïve file #1.txt"]);
        expect(files[0]).toEqual({ path: "README.md", sha: blobSha("# Example\n"), size: 10, executable: false });
        expect(leftOut).toEqual([]);
        expect(bytes).toBe(10 + 0 + 22 + 6);
        expect(vetListing(entry({ mode: "100755" }), 40).files[0]).toMatchObject({ executable: true });
    });

    it("leaves out links and submodules, and names them", () => {
        const { files, leftOut } = vet([...SITE_WITH_MORE, { path: "__MACOSX/x", data: "1" }, { path: "a.crswap", data: "2" }]);
        expect(files).toHaveLength(SITE.length);
        expect(leftOut).toEqual([{ path: "__MACOSX/x", kind: "reserved" }, { path: "a.crswap", kind: "reserved" },
            { path: "latest", kind: "link" }, { path: "vendor/lib", kind: "submodule" }]);
    });

    it.each([
        ["../outside", "bad-path"], ["a/../../b", "bad-path"], ["./a", "bad-path"], ["/etc/passwd", "bad-path"], ["C:/x", "bad-path"], ["C:\\x", "bad-path"],
        ["a\\b", "bad-path"], ["a//b", "bad-path"], ["a/", "bad-path"], ["", "bad-path"], ["a\u0000b", "bad-path"], ["a\nb", "bad-path"], ["\ud800", "bad-path"],
        ["x".repeat(256), "bad-path"], [Array(300).fill("abcd").join("/"), "bad-path"]
    ])("refuses the path %j", (path, expected) => {
        expect(code(() => vetListing(entry({ path }), 40))).toBe(expected);
        // Also of what is left out, and of a folder
        expect(code(() => vetListing(entry({ path, mode: "120000" }), 40))).toBe(expected);
        expect(code(() => vetListing(entry({ path, mode: "160000", type: "commit" }), 40))).toBe(expected);
        expect(code(() => vetListing(entry({ path, mode: "040000", type: "tree" }), 40))).toBe(expected);
    });

    it("says of a refused path what is wrong with it, and of a repository, not of a zip", () => {
        const refused = (path: string) => {
            try {
                vetListing(entry({ path }), 40);
            } catch (error) {
                return (error as Error).message;
            }
            return "";
        };
        expect(refused("../outside")).toBe("The repository has a path with \".\" or \"..\", which could lead out of the project's folder. (../outside)");
        expect(refused("/etc/passwd")).toContain("absolute path");
        expect(refused("a\u202eb\nc")).not.toMatch(/[\u202e\n]/);
    });

    it("refuses two names that are one file on some computers, and a file that is also a folder", () => {
        expect(code(() => vet([{ path: "Readme.md" }, { path: "README.md" }]))).toBe("bad-path");
        expect(code(() => vetListing({ truncated: false, tree: [{ path: "a", mode: "100644", type: "blob", sha: SHA, size: 0 },
            { path: "a/b", mode: "100644", type: "blob", sha: SHA, size: 0 }] }, 40))).toBe("bad-path");
    });

    it("refuses a list that is cut short", () => {
        expect(code(() => vetListing(treeOf(SITE, true), 40))).toBe("truncated");
    });

    it("refuses what is not a list of files", () => {
        for (const bad of [null, [], "x", 1, {}, { tree: [] }, { truncated: false }, { tree: {}, truncated: false }, { tree: [], truncated: "false" }, { tree: [null], truncated: false },
            { tree: [[]], truncated: false }, { tree: ["a"], truncated: false }]) {
            expect(code(() => vetListing(bad, 40)), JSON.stringify(bad)).toBe("bad-answer");
        }
        for (const more of [{ path: 1 }, { path: undefined }, { mode: 100644 }, { type: undefined }, { sha: undefined }, { sha: "abc" }, { sha: "A".repeat(40) }, { sha: "a".repeat(64) },
            { size: undefined }, { size: "1" }, { size: -1 }, { size: 1.5 }, { size: NaN }, { size: Infinity }, { size: 2 ** 60 }]) {
            expect(code(() => vetListing(entry(more), 40)), JSON.stringify(more)).toBe("bad-answer");
        }
        // The ids are as long as the commit's
        expect(code(() => vetListing(entry({ sha: "a".repeat(64) }), 64))).toBe("accepted");
    });

    it("refuses an entry that is neither a file, a folder, a link nor a submodule, or whose kind and mode do not agree", () => {
        for (const more of [{ mode: "100664" }, { mode: "000000" }, { mode: "040000" }, { mode: "160000" }, { mode: "100644", type: "tree" }, { mode: "100644", type: "commit" },
            { mode: "120000", type: "tree" }, { mode: "040000", type: "blob" }, { mode: "160000", type: "blob" }, { mode: "", type: "blob" }, { mode: "100644", type: "tag" }]) {
            expect(code(() => vetListing(entry(more), 40)), JSON.stringify(more)).toBe("special-file");
        }
    });

    it("refuses more files or more bytes than the limits, going by the list alone", () => {
        const many = Array.from({ length: 4 }, (_, i) => ({ path: "f" + i, data: "12345" }));
        expect(vet(many, { files: 4, bytes: 20 }).files).toHaveLength(4);
        expect(code(() => vet(many, { files: 3, bytes: 20 }))).toBe("too-many-files");
        expect(code(() => vet(many, { files: 4, bytes: 19 }))).toBe("too-large");
        // Links, submodules and folders are not counted
        expect(vet([...many, { path: "l", mode: "120000", data: "f0" }, { path: "d/s", mode: "160000" }], { files: 4, bytes: 20 }).files).toHaveLength(4);
        expect(GITHUB_LIMITS).toEqual({ files: 5_000, bytes: 200_000_000 });
        try {
            vet(many, { files: 3, bytes: 20 });
        } catch (error) {
            expect((error as Error).message).toBe("The repository has more than 3 files, the most that jZed opens.");
        }
        expect(code(() => vetListing({ truncated: false, tree: Array(200_001).fill(null) }, 40))).toBe("too-many-files");
    });
});

describe("what is kept about where a project came from", () => {
    const address = { owner: "example-owner", repo: "example-repo", ref: "main" };
    // Noon of that day wherever the test runs
    const at = new Date(2027, 0, 1, 12).getTime();

    it("has the owner, the repository, the ref as asked, the commit, the time, and every file with its id", () => {
        const listing = vet(SITE_WITH_MORE);
        expect(sourceOf(address, COMMIT, at)).toEqual({ kind: "github", owner: "example-owner", repo: "example-repo", ref: "main", commit: COMMIT, fetched: at });
        expect(sourceOf({ ...address, ref: null }, COMMIT, at)).toMatchObject({ ref: "" });
        const origin = originOf(address, COMMIT, at, listing);
        expect(origin).toEqual({
            version: 1, host: "github.com", owner: "example-owner", repo: "example-repo", ref: "main", commit: COMMIT, fetched: at,
            files: listing.files, leftOut: [{ path: "latest", kind: "link" }, { path: "vendor/lib", kind: "submodule" }]
        });
        expect(origin.files.find(({ path }) => path === "src/main.js")).toEqual({ path: "src/main.js", sha: blobSha("console.log('hello');\n"), size: 22, executable: false });
        expect(originOf({ ...address, ref: null }, COMMIT, at, listing).ref).toBeNull();
        // It is what is written, as JSON
        expect(JSON.parse(JSON.stringify(origin))).toEqual(origin);
    });

    it("is said in one line", () => {
        expect(describeSource(sourceOf(address, COMMIT, at), 0)).toBe("from github.com/example-owner/example-repo, branch or tag main, commit 1a2b3c4, fetched 1 Jan 2027");
        expect(describeSource(sourceOf({ ...address, ref: null }, COMMIT, at), 0)).toBe("from github.com/example-owner/example-repo, default branch, commit 1a2b3c4, fetched 1 Jan 2027");
        // A commit that was asked for by its id is named once
        expect(describeSource(sourceOf({ ...address, ref: COMMIT }, COMMIT, at), 0)).toBe("from github.com/example-owner/example-repo, commit 1a2b3c4, fetched 1 Jan 2027");
        expect(describeSource(sourceOf({ ...address, ref: "1a2b3c4d" }, COMMIT, at), 0)).toBe("from github.com/example-owner/example-repo, commit 1a2b3c4, fetched 1 Jan 2027");
        // A record of before the time was kept
        expect(describeSource({ kind: "github", owner: "o", repo: "r", ref: "main", commit: COMMIT }, at)).toBe("from github.com/o/r, branch or tag main, commit 1a2b3c4, fetched 1 Jan 2027");
    });

    it("shows nothing of a record that does not look right", () => {
        const odd = describeSource({ kind: "github", owner: "<b>", repo: "a/../b", ref: "x\ny" + "z".repeat(100), commit: "<script>", fetched: "now" as unknown as number }, at);
        expect(odd).toMatch(/^from GitHub, branch or tag x y?z+(\.\.\.|\u2026), fetched 1 Jan 2027$/);
        expect(odd.length).toBeLessThan(120);
    });
});
