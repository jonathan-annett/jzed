/** What may be typed to name a repository on GitHub (app/js/zip/github_address.ts) */
import { describe, expect, it } from "vitest";
import { addressProblem, addressText, isRef, parseAddress } from "../app/js/zip/github_address.ts";

const good = (text: string) => {
    const parsed = parseAddress(text);
    return "address" in parsed ? parsed.address : parsed.problem;
};

describe("the address of a repository", () => {
    it.each([
        ["example-owner/example-repo", "example-owner", "example-repo", null],
        ["  example-owner/example-repo  ", "example-owner", "example-repo", null],
        ["example-owner/example-repo/", "example-owner", "example-repo", null],
        ["example-owner/example-repo.git", "example-owner", "example-repo", null],
        ["example-owner/.github", "example-owner", ".github", null],
        ["Example-Owner/Example_Repo.js", "Example-Owner", "Example_Repo.js", null],
        ["a/b", "a", "b", null],
        ["managed_user/x", "managed_user", "x", null],
        ["example-owner/example-repo@main", "example-owner", "example-repo", "main"],
        ["example-owner/example-repo@feature/one", "example-owner", "example-repo", "feature/one"],
        ["example-owner/example-repo@v1.0.0", "example-owner", "example-repo", "v1.0.0"],
        ["example-owner/example-repo@user@host", "example-owner", "example-repo", "user@host"],
        ["example-owner/example-repo@1a2b3c4", "example-owner", "example-repo", "1a2b3c4"],
        ["example-owner/example-repo.git@main", "example-owner", "example-repo", "main"],
        ["https://github.com/example-owner/example-repo", "example-owner", "example-repo", null],
        ["https://github.com/example-owner/example-repo/", "example-owner", "example-repo", null],
        ["https://github.com/example-owner/example-repo.git", "example-owner", "example-repo", null],
        ["https://github.com/example-owner/example-repo/tree/main", "example-owner", "example-repo", "main"],
        ["https://github.com/example-owner/example-repo/tree/main/", "example-owner", "example-repo", "main"],
        ["https://github.com/example-owner/example-repo/tree/feature/one", "example-owner", "example-repo", "feature/one"]
    ])("reads %s", (text, owner, repo, ref) => {
        expect(good(text)).toEqual({ owner, repo, ref });
        expect(addressProblem(text)).toBeNull();
    });

    it.each([
        "", "   ", "example-repo", "example-owner/", "/example-repo", "a/b/c", "example-owner/example-repo/tree/main",
        "example-owner example-repo", "example owner/example-repo", "example-owner/example repo",
        "-owner/x", "own.er/x", "o".repeat(40) + "/x", "owner/" + "r".repeat(101), "owner/.", "owner/..", "owner/.git", "owner/a%2fb", "owner/a?b", "owner/a#b",
        "owner/caf\u00e9", "\u043ewner/x", "owner/x@", "owner/x@a..b", "owner/x@a b", "owner/x@-x~1", "owner/x@a^", "owner/x@a:b", "owner/x@/a", "owner/x@a/", "owner/x@a//b",
        "owner/x@.a", "owner/x@a.lock", "owner/x@a.", "owner/x@a@{1}", "owner/x@@", "owner/x@a\\b", "owner/x@a\u0000b", "owner/x@" + "r".repeat(256),
        "http://github.com/owner/x", "https://github.com", "https://github.com/", "https://github.com/owner", "https://github.com/owner/",
        "https://www.github.com/owner/x", "https://gist.github.com/owner/x", "https://github.com.example.com/owner/x", "https://example.com/owner/x",
        "https://github.com@example.com/owner/x", "https://user:pass@github.com/owner/x", "https://github.com:8443/owner/x", "HTTPS://GITHUB.COM/owner/x",
        "https://github.com//owner/x", "https://github.com/owner//x", "https://github.com/owner/x/blob/main/README.md", "https://github.com/owner/x/issues",
        "https://github.com/owner/x/tree", "https://github.com/owner/x/tree/", "https://github.com/owner/x/tree/a..b", "https://github.com/owner/x?tab=readme",
        "https://github.com/owner/x#readme", "https://github.com/owner/../x", "https://github.com/owner/x/tree/../../y",
        "git@github.com:owner/x.git", "ssh://git@github.com/owner/x", "//github.com/owner/x", "github.com/owner/x", "javascript:alert(1)", "file:///etc/passwd",
        "https://api.github.com/repos/owner/x", "https://raw.githubusercontent.com/owner/x/main/a"
    ])("refuses %j with a sentence", (text) => {
        const parsed = parseAddress(text);
        expect(parsed).toEqual({ problem: expect.stringMatching(/^[A-Z].*\.$/) });
        expect(addressProblem(text)).toBe((parsed as { problem: string }).problem);
    });

    it("says what is wrong", () => {
        expect(addressProblem("https://example.com/owner/x")).toContain("https://github.com/");
        expect(addressProblem("-owner/x")).toContain("user or organisation");
        expect(addressProblem("owner/a b")).toContain("name of a repository");
        expect(addressProblem("owner/x@a..b")).toContain("branch, tag or commit");
        expect(addressProblem("https://github.com/owner/x/issues")).toContain("/tree/branch");
    });

    it("writes an address back as it is shown", () => {
        expect(addressText({ owner: "o", repo: "r", ref: null })).toBe("o/r");
        expect(addressText({ owner: "o", repo: "r", ref: "v1" })).toBe("o/r@v1");
    });

    it("knows git's rules for the names of branches and tags", () => {
        for (const ref of ["main", "feature/one", "v1.0", "a-b_c", "caf\u00e9", "release#1", "100%", "HEAD", "a@b"]) {
            expect(isRef(ref), ref).toBe(true);
        }
        for (const ref of ["", "a b", "a..b", "a~1", "a^", "a:b", "a?b", "a*b", "a[b", "a\\b", "/a", "a/", "a//b", ".a", "a/.b", "a.lock", "a.", "a@{b", "@", "a\nb", "a\u2028b"]) {
            expect(isRef(ref), JSON.stringify(ref)).toBe(false);
        }
    });
});
