/**
 * Fetching a repository from GitHub (app/js/zip/github_fetch.ts, make_project.ts),
 * with a stand-in for `fetch`: nothing here asks GitHub.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { GithubError } from "../app/js/zip/github_errors.ts";
import { AT_A_TIME, commitUrl, fileUrl, listingUrl, readRepository, retryTime, type Fetcher } from "../app/js/zip/github_fetch.ts";
import { makeFromGithub } from "../app/js/zip/github_make.ts";
import { Cancelled, newProgress } from "../app/js/zip/progress.ts";
import { ProjectStore } from "../app/js/zip/store.ts";
import { FakeLocks, FakeStorage } from "./support/fake_storage";
import { API, blobSha, bytesOf, COMMIT, encodePath, OWNER, RAW, REPO, SITE, SITE_WITH_MORE, treeOf, type RepoEntry } from "./support/github_repo";

const ADDRESS = { owner: OWNER, repo: REPO, ref: null };
const HEAD = `${API}/repos/${OWNER}/${REPO}/commits/HEAD`;
const TREE = `${API}/repos/${OWNER}/${REPO}/git/trees/${COMMIT}?recursive=1`;
const raw = (path: string) => `${RAW}/${OWNER}/${REPO}/${COMMIT}/${encodePath(path)}`;

type Answer = Response | (() => Response | Promise<Response>);

/** A stand-in for GitHub: answers what `answers` has, and notes every request */
class FakeGithub {
    readonly asked: { url: string; init: RequestInit }[] = [];
    readonly answers = new Map<string, Answer>();
    /** Requests that have no answer yet, at the most at one time */
    most = 0;
    private open = 0;

    constructor(entries: readonly RepoEntry[] = SITE, ref = "HEAD") {
        this.answers.set(`${API}/repos/${OWNER}/${REPO}/commits/${ref}`, () => new Response(COMMIT));
        this.answers.set(TREE, () => Response.json(treeOf(entries)));
        for (const { path, data, mode } of entries) {
            if (mode === undefined) {
                this.answers.set(raw(path), () => new Response(bytesOf(data) as Uint8Array<ArrayBuffer>));
            }
        }
    }

    readonly fetcher: Fetcher = async (url, init) => {
        this.asked.push({ url, init });
        this.most = Math.max(this.most, ++this.open);
        try {
            // As the network: not at once, and not after the request was stopped
            await new Promise((resolve) => setTimeout(resolve, 1));
            if (init.signal?.aborted) {
                throw new DOMException("Stopped", "AbortError");
            }
            const answer = this.answers.get(url);
            if (!answer) {
                throw new Error("Not expected: " + url);
            }
            return typeof answer === "function" ? await answer() : answer;
        } finally {
            this.open--;
        }
    };

    get urls() {
        return this.asked.map(({ url }) => url);
    }
}

const options = (github: FakeGithub, more: object = {}) => ({ fetcher: github.fetcher, signal: new AbortController().signal, ...more });
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const failure = async (action: Promise<unknown>) => {
    try {
        await action;
    } catch (error) {
        return error instanceof GithubError ? error.code : error instanceof Cancelled ? "cancelled" : String(error);
    }
    return "resolved";
};
const message = (action: Promise<unknown>) => action.then(() => "", (error: Error) => error.message);
async function readAll(github: FakeGithub, more: object = {}) {
    const { files } = await readRepository(ADDRESS, options(github, more));
    const read: string[] = [];
    for (const file of files) {
        read.push(text(await file.read()));
    }
    return read;
}

describe("the requests", () => {
    it("go to two hosts, for the commit, its list and each file of that commit", async () => {
        const github = new FakeGithub();
        const { commit, listing, files } = await readRepository(ADDRESS, options(github));
        expect(commit).toBe(COMMIT);
        expect(github.urls).toEqual([HEAD, TREE]);
        expect(listing.files.map(({ path }) => path)).toEqual(files.map(({ path }) => path));
        expect(await readAll(github)).toEqual(["# Example\n", "", "console.log('hello');\n", "café\n"]);
        expect(github.urls.slice(4).sort()).toEqual(["README.md", "empty.txt", "src/main.js", "src/naïve file #1.txt"].map(raw).sort());
        expect(raw("src/naïve file #1.txt")).toBe(`${RAW}/${OWNER}/${REPO}/${COMMIT}/src/na%C3%AFve%20file%20%231.txt`);
        for (const url of github.urls) {
            expect(["api.github.com", "raw.githubusercontent.com"]).toContain(new URL(url).hostname);
        }
    });

    it("carry nothing that says who asks, and follow no redirect", async () => {
        const github = new FakeGithub();
        await readAll(github);
        expect(github.asked.length).toBe(6);
        for (const { url, init } of github.asked) {
            expect(init, url).toMatchObject({ method: "GET", credentials: "omit", referrerPolicy: "no-referrer", redirect: "manual", mode: "cors" });
            const headers = new Headers(init.headers);
            expect([...headers.keys()].filter((name) => name !== "accept"), url).toEqual([]);
            expect(headers.has("authorization")).toBe(false);
            expect(init.body).toBeUndefined();
        }
        expect(new Headers(github.asked[0]!.init.headers).get("accept")).toBe("application/vnd.github.sha");
        expect(new Headers(github.asked[1]!.init.headers).get("accept")).toBe("application/vnd.github+json");
        expect(github.asked[2]!.init.headers).toBeUndefined();
    });

    it("name a branch, tag or commit in the address, each part encoded", () => {
        expect(commitUrl(ADDRESS)).toBe(HEAD);
        expect(commitUrl({ ...ADDRESS, ref: "feature/one#2" })).toBe(`${API}/repos/${OWNER}/${REPO}/commits/feature/one%232`);
        expect(listingUrl(ADDRESS, COMMIT)).toBe(TREE);
        expect(fileUrl(ADDRESS, COMMIT, "a b/c?d")).toBe(`${RAW}/${OWNER}/${REPO}/${COMMIT}/a%20b/c%3Fd`);
    });

    it("are few at a time, however many files there are", async () => {
        const many = Array.from({ length: 40 }, (_, i) => ({ path: `f${String(i).padStart(2, "0")}`, data: "file " + i }));
        const github = new FakeGithub(many);
        expect(await readAll(github)).toEqual(many.map(({ data }) => data));
        expect(github.most).toBe(AT_A_TIME);
        expect(github.asked.length).toBe(42);
    });
});

describe("answers that are not what was asked for", () => {
    const answerTo = async (url: string, answer: Answer, ref: string | null = null) => {
        const github = new FakeGithub(SITE, ref ?? "HEAD");
        github.answers.set(url, answer);
        const read = (async () => {
            const { files } = await readRepository({ ...ADDRESS, ref }, options(github, { now: () => Date.UTC(2027, 0, 1, 12, 0, 30) }));
            for (const file of files) {
                await file.read();
            }
        })();
        return { code: await failure(read), message: await message(read), github };
    };

    it("a repository that is not there, or private", async () => {
        const { code, message, github } = await answerTo(HEAD, new Response("{}", { status: 404 }));
        expect(code).toBe("not-found");
        expect(message).toBe("GitHub has no public repository with this name. It may be private, or the name may be spelled another way.");
        expect(github.urls).toEqual([HEAD]);
        const named = await answerTo(`${API}/repos/${OWNER}/${REPO}/commits/no-such`, new Response("{}", { status: 404 }), "no-such");
        expect(named.message).toContain("or the repository has no branch, tag or commit called no-such.");
        expect((await answerTo(`${API}/repos/${OWNER}/${REPO}/commits/x`, new Response("{}", { status: 422 }), "x")).code).toBe("no-such-ref");
        expect((await answerTo(HEAD, new Response("{}", { status: 409 }))).code).toBe("empty");
        expect((await answerTo(HEAD, new Response("{}", { status: 500 }))).message).toBe("GitHub answered with the error 500.");
        expect((await answerTo(HEAD, new Response("{}", { status: 403 }))).code).toBe("refused");
    });

    it("the limit on requests, with the time when it can be tried again", async () => {
        const reset = String(Date.UTC(2027, 0, 1, 12, 31, 10) / 1000);
        const clock = new Date(Date.UTC(2027, 0, 1, 12, 32)).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
        for (const [status, headers] of [[403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }], [429, { "x-ratelimit-reset": reset }], [403, { "retry-after": "1840" }]] as const) {
            const { code, message, github } = await answerTo(HEAD, new Response("{}", { status, headers }));
            expect(code).toBe("limit");
            expect(message).toBe("GitHub's limit on requests has been reached. For people who are not signed in it is 60 requests an hour, counted for " +
                `the network address that they share with others. It can be tried again after ${clock}.`);
            expect(github.urls).toEqual([HEAD]);
        }
        expect((await answerTo(TREE, new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } }))).code).toBe("limit");
        expect((await answerTo(raw("README.md"), new Response("", { status: 429 }))).message).toContain("Try again later.");
        // A time that cannot be right is not shown
        for (const odd of ["soon", "-1", "99999999999", "0", ""]) {
            expect(retryTime(new Headers({ "x-ratelimit-reset": odd }), Date.UTC(2027, 0, 1)), odd).toBeNull();
        }
        // On another day, the day is said
        const now = new Date(2027, 0, 1, 23, 50).getTime();
        expect(retryTime(new Headers({ "retry-after": "1200" }), now)).toBe("00:10 on 2 Jan");
        expect(retryTime(new Headers({ "retry-after": "300" }), now)).toBe("23:55");
    });

    it("a redirect is not followed", async () => {
        // As a browser gives it, which shows nothing of it; and as other programs do, with the status
        const hidden = Object.defineProperty(new Response(null), "type", { value: "opaqueredirect" });
        for (const answer of [hidden, new Response(null, { status: 301, headers: { location: "https://example.com/" } }), new Response(null, { status: 302 })]) {
            const github = new FakeGithub();
            github.answers.set(HEAD, answer);
            expect(await failure(readRepository(ADDRESS, options(github)))).toBe("redirect");
            expect(github.urls).toEqual([HEAD]);
        }
    });

    it("no network", async () => {
        const { code, message } = await answerTo(HEAD, () => {
            throw new TypeError("Failed to fetch");
        });
        expect(code).toBe("offline");
        expect(message).toBe("GitHub could not be reached. This computer may be offline.");
    });

    it("an id of a commit or a list that is something else", async () => {
        expect((await answerTo(HEAD, new Response("<html>"))).code).toBe("bad-answer");
        expect((await answerTo(HEAD, new Response("x".repeat(10_000)))).code).toBe("bad-answer");
        expect((await answerTo(TREE, new Response("not json"))).code).toBe("bad-answer");
        expect((await answerTo(TREE, new Response(new Uint8Array([0xff, 0xfe])))).code).toBe("bad-answer");
        expect((await answerTo(TREE, Response.json(treeOf(SITE, true)))).code).toBe("truncated");
        expect((await answerTo(TREE, Response.json(treeOf([{ path: "../x", data: "" }])))).code).toBe("bad-path");
        expect((await answerTo(TREE, new Response("{}", { status: 404 }))).code).toBe("not-found");
    });

    it("a file that is missing, longer or shorter than the list states, or not the content that the list names", async () => {
        const missing = await answerTo(raw("src/main.js"), new Response("", { status: 404 }));
        expect(missing.code).toBe("file-missing");
        expect(missing.message).toBe("A file of the repository could not be fetched: GitHub answered with the error 404. (src/main.js)");
        expect((await answerTo(raw("src/main.js"), new Response("console.log('hello');\n!"))).code).toBe("wrong-size");
        expect((await answerTo(raw("src/main.js"), new Response("console.log('hello');"))).code).toBe("wrong-size");
        expect((await answerTo(raw("empty.txt"), new Response("x"))).code).toBe("wrong-size");
        expect((await answerTo(raw("src/main.js"), new Response("console.log('HELLO');\n"))).code).toBe("wrong-content");
    });

    it("more bytes than the limit, counted as they arrive and not as the list states them", async () => {
        const entries = [{ path: "a", data: "12345" }, { path: "b", data: "12345" }];
        const github = new FakeGithub(entries);
        expect(await readAll(github, { limits: { files: 10, bytes: 10 } })).toEqual(["12345", "12345"]);
        // The list says 5 bytes for each, and b sends more: stopped at the first byte too many
        let sent = 0;
        github.answers.set(raw("b"), () => new Response(new ReadableStream({
            pull(controller) {
                sent++;
                controller.enqueue(new Uint8Array(4));
            }
        })));
        expect(await failure(readAll(github, { limits: { files: 10, bytes: 10 } }))).toBe("wrong-size");
        expect(sent).toBeLessThan(10);
        // A list that states small sizes for much content does not get past the limit of all bytes
        const lying = new FakeGithub(entries);
        lying.answers.set(TREE, () => Response.json({ ...treeOf(entries), tree: treeOf(entries).tree.map((entry) => ({ ...entry, size: 6 })) }));
        lying.answers.set(raw("a"), () => new Response("123456"));
        lying.answers.set(raw("b"), () => new Response("123456"));
        expect(await failure(readAll(lying, { limits: { files: 10, bytes: 11 } }))).toBe("too-large");
        expect(await failure(readAll(new FakeGithub(entries), { limits: { files: 10, bytes: 9 } }))).toBe("too-large");
        expect(await failure(readAll(new FakeGithub(entries), { limits: { files: 1, bytes: 10 } }))).toBe("too-many-files");
    });

    it("stops when the user cancels", async () => {
        const github = new FakeGithub();
        const stop = new AbortController();
        const { files } = await readRepository(ADDRESS, { fetcher: github.fetcher, signal: stop.signal });
        const reading = files[0]!.read();
        stop.abort();
        expect(await failure(reading)).toBe("cancelled");
        expect(await failure(files[1]!.read())).toBe("cancelled");
        expect(await failure(readRepository(ADDRESS, { fetcher: github.fetcher, signal: stop.signal }))).toBe("cancelled");
    });
});

describe("the project that is made of a repository", () => {
    let storage: FakeStorage;
    let store: ProjectStore;
    beforeEach(async () => {
        storage = new FakeStorage();
        store = await ProjectStore.open(storage as unknown as FileSystemDirectoryHandle, new FakeLocks());
    });
    const make = (github: FakeGithub, more: object = {}, ref: string | null = null) =>
        makeFromGithub(store, { ...ADDRESS, ref }, { fetcher: github.fetcher, progress: newProgress("list"), cancelled: () => false, ...more });
    /** Everything that is in the storage */
    const kept = () => storage.paths();

    it("has the files, is named after the repository, and remembers where it came from", async () => {
        const before = Date.now();
        const progress = newProgress("list");
        const { record, leftOut } = await make(new FakeGithub(SITE_WITH_MORE, "main"), { progress }, "main");
        expect(leftOut).toEqual([{ path: "latest", kind: "link" }, { path: "vendor/lib", kind: "submodule" }]);
        expect(record).toMatchObject({ name: REPO, hasZip: false, version: 2, revision: 0, source: { kind: "github", owner: OWNER, repo: REPO, ref: "main", commit: COMMIT } });
        const { fetched } = record.source as { fetched: number };
        expect(fetched).toBeGreaterThanOrEqual(before);
        expect(fetched).toBeLessThanOrEqual(Date.now());
        expect(progress).toMatchObject({ phase: "fetch", files: 4, total: 4, bytes: 38 });
        const files = await store.files(record.id);
        expect(files.map(({ path }) => path)).toEqual(["README.md", "empty.txt", "src/main.js", "src/naïve file #1.txt"]);
        expect(text(await files[2]!.read())).toBe("console.log('hello');\n");
        // Beside the files, not among them
        const base = `zip-projects/${record.id}/`;
        expect(kept().sort()).toEqual([...files.map(({ path }) => base + "files/" + path), base + "origin.json", base + "project.json"].sort());
        expect(await store.origin(record.id)).toEqual({
            version: 1, host: "github.com", owner: OWNER, repo: REPO, ref: "main", commit: COMMIT, fetched,
            files: [
                { path: "README.md", sha: blobSha("# Example\n"), size: 10, executable: false },
                { path: "empty.txt", sha: blobSha(""), size: 0, executable: false },
                { path: "src/main.js", sha: blobSha("console.log('hello');\n"), size: 22, executable: false },
                { path: "src/naïve file #1.txt", sha: blobSha("café\n"), size: 6, executable: false }
            ],
            leftOut: [{ path: "latest", kind: "link" }, { path: "vendor/lib", kind: "submodule" }]
        });
        expect(await (await ProjectStore.open(storage as unknown as FileSystemDirectoryHandle, new FakeLocks())).list()).toEqual([record]);
        // A project of another kind has no such file
        const other = await store.createNamed([{ path: "a", read: async () => new Uint8Array() }], "Notes");
        expect(await store.origin(other.id)).toBeNull();
    });

    it("gets a name that no other project has", async () => {
        const names = [];
        for (let i = 0; i < 3; i++) {
            names.push((await make(new FakeGithub())).record.name);
        }
        expect(names).toEqual([REPO, REPO + " (2)", REPO + " (3)"]);
        await store.createNamed([{ path: "a", read: async () => new Uint8Array() }], REPO.toUpperCase() + " (4)");
        expect((await make(new FakeGithub())).record.name).toBe(REPO + " (5)");
        expect((await make(new FakeGithub(SITE, "v1"), {}, "v1")).record.source).toMatchObject({ ref: "v1" });
        expect((await store.list()).map(({ source }) => source.kind === "github" && source.ref).sort()).toEqual(["", "", "", "", "v1", false].sort());
    });

    it.each([
        ["the repository is not there", (github: FakeGithub) => github.answers.set(HEAD, new Response("", { status: 404 })), "not-found"],
        ["the list has a path that leads outside", (github: FakeGithub) => github.answers.set(TREE, Response.json(treeOf([...SITE, { path: "a/../../b", data: "" }]))), "bad-path"],
        ["the first file fails", (github: FakeGithub) => github.answers.set(raw("README.md"), new Response("", { status: 500 })), "file-missing"],
        ["a file half way fails", (github: FakeGithub) => github.answers.set(raw("src/main.js"), new Response("", { status: 404 })), "file-missing"],
        ["the last file is not what the list says", (github: FakeGithub) => github.answers.set(raw("src/naïve file #1.txt"), new Response("cafe!\n")), "wrong-content"],
        ["the connection is lost in a file", (github: FakeGithub) => github.answers.set(raw("src/main.js"), () => new Response(new ReadableStream({
            pull(controller) {
                controller.error(new TypeError("network error"));
            }
        }))), "offline"],
        ["the limit on requests is reached half way", (github: FakeGithub) => github.answers.set(raw("src/main.js"), new Response("", { status: 429 })), "limit"]
    ])("leaves nothing behind when %s", async (_, change, code) => {
        const github = new FakeGithub();
        change(github);
        expect(await failure(make(github))).toBe(code);
        expect(kept()).toEqual([]);
        expect(await store.list()).toEqual([]);
        expect(await store.isEmpty()).toBe(true);
    });

    it("leaves nothing behind when there is no room, or when the check before the files refuses", async () => {
        storage.power.writes = 2;
        storage.power.error = "QuotaExceededError";
        await expect(make(new FakeGithub())).rejects.toMatchObject({ code: "storage-full" });
        expect(kept()).toEqual([]);
        storage.power.writes = Infinity;
        const github = new FakeGithub();
        await expect(make(github, { beforeFiles: async (bytes: number) => Promise.reject(new Error("no room for " + bytes)) })).rejects.toThrow("no room for 38");
        // No file was asked for
        expect(github.urls).toEqual([HEAD, TREE]);
        expect(kept()).toEqual([]);
    });

    it.each([0, 1, 2, 3, 4, 5])("leaves nothing behind when the user cancels after %i requests", async (after) => {
        const github = new FakeGithub();
        let cancelled = false;
        const fetcher: Fetcher = (url, init) => {
            cancelled ||= github.asked.length >= after;
            return github.fetcher(url, init);
        };
        expect(await failure(make(github, { fetcher, cancelled: () => cancelled }))).toBe("cancelled");
        expect(kept()).toEqual([]);
        expect(await store.list()).toEqual([]);
    });

    it("does not touch the projects that are there when one fails", async () => {
        const { record } = await make(new FakeGithub());
        const before = kept().sort();
        const github = new FakeGithub();
        github.answers.set(raw("src/main.js"), new Response("", { status: 404 }));
        expect(await failure(make(github))).toBe("file-missing");
        expect(kept().sort()).toEqual(before);
        expect(await store.list()).toEqual([record]);
    });
});
