/**
 * A public repository on GitHub, opened as a browser project without signing in.
 *
 * No test here asks GitHub, or any other site, for anything. The two hosts
 * that the editor fetches from are played by the test: every request to them
 * that the test did not expect is stopped and fails the test, and so does one
 * that carries a cookie, an `Authorization` header or a referrer. The address,
 * the checks of GitHub's answers and the record are in unit/github_*.test.ts.
 */
import { readFileSync } from "node:fs";
import type { BrowserContext, Page, Route } from "@playwright/test";
import { openZip } from "../app/js/zip/read.ts";
import { API, blobSha, bytesOf, COMMIT, encodePath, OWNER, RAW, REPO, SITE, SITE_WITH_MORE, treeOf, type RepoEntry } from "../unit/support/github_repo.ts";
import { activeSession, expect, gotoFile, openPicker, openProject, pickerEntry, runCommand, test as base, waitForProject, type Problems } from "./fixtures";
import { fileList } from "./local_folder";
import { dialog, edit, indicator, kept, NOTHING, press } from "./zip_files";

const OPEN = "Project:Open GitHub Repository";
const CORS = {
    "access-control-allow-origin": "*",
    // As GitHub: without it a page cannot read when the limit ends
    "access-control-expose-headers": "ETag, Link, Location, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Used, X-RateLimit-Resource, X-RateLimit-Reset"
};

type Answer = { status?: number; body?: string | Buffer; headers?: Record<string, string>; contentType?: string };
type Play = Answer | ((route: Route) => Promise<void>);

/** The two hosts, played. `asked`: every request to them, with all that the browser sent along */
class Github {
    readonly answers = new Map<string, Play>();
    readonly asked: { url: string; method: string; headers: Record<string, string> }[] = [];
    readonly unexpected: string[] = [];

    /** Answers for a repository: the commit of `ref`, its list of files, and each file */
    serve(entries: readonly RepoEntry[], ref = "HEAD") {
        this.answers.set(commitUrl(ref), { body: COMMIT, contentType: "application/vnd.github.sha; charset=utf-8" });
        this.answers.set(TREE, { body: JSON.stringify(treeOf(entries)), contentType: "application/json; charset=utf-8" });
        for (const { path, data, mode } of entries) {
            if (mode === undefined) {
                this.answers.set(raw(path), { body: Buffer.from(bytesOf(data)), contentType: "text/plain; charset=utf-8" });
            }
        }
    }

    get urls() {
        return this.asked.map(({ url }) => url);
    }

    async handle(route: Route) {
        const request = route.request();
        const url = request.url();
        this.asked.push({ url, method: request.method(), headers: await request.allHeaders() });
        const play = request.method() === "GET" ? this.answers.get(url) : undefined;
        if (!play) {
            this.unexpected.push(`${request.method()} ${url}`);
            return route.abort();
        }
        if (typeof play === "function") {
            return play(route);
        }
        return route.fulfill({ status: play.status ?? 200, body: play.body ?? "", contentType: play.contentType ?? "application/json", headers: { ...CORS, ...play.headers } });
    }
}

const commitUrl = (ref = "HEAD") => `${API}/repos/${OWNER}/${REPO}/commits/${ref}`;
const TREE = `${API}/repos/${OWNER}/${REPO}/git/trees/${COMMIT}?recursive=1`;
const raw = (path: string) => `${RAW}/${OWNER}/${REPO}/${COMMIT}/${encodePath(path)}`;
const FILES = ["/README.md", "/empty.txt", "/src/main.js", "/src/naïve file #1.txt"];

async function play(context: BrowserContext, github: Github) {
    // Cookies that a browser would send along if it were allowed to
    await context.addCookies(["api.github.com", "raw.githubusercontent.com"].map((domain) =>
        ({ name: "user_session", value: "secret", domain, path: "/", secure: true, sameSite: "None" as const })));
    for (const host of [API, RAW]) {
        await context.route(host + "/**", (route) => github.handle(route));
    }
}

const test = base.extend<{ github: Github }>({
    // After `problems`, whose own stand-in for other hosts then never sees these two
    github: [async ({ context, problems }: { context: BrowserContext; problems: Problems }, use: (github: Github) => Promise<void>) => {
        void problems;
        const github = new Github();
        await play(context, github);
        await use(github);
        expect(github.unexpected, "requests to GitHub that the test did not expect").toEqual([]);
        for (const { url, method, headers } of github.asked) {
            expect(method, url).toBe("GET");
            expect(Object.keys(headers).filter((name) => ["authorization", "cookie", "referer", "proxy-authorization"].includes(name)), url).toEqual([]);
            expect(JSON.stringify(headers), url).not.toContain("secret");
            expect(new URL(url).search.replace("?recursive=1", ""), url).toBe("");
        }
    }, { auto: true }]
});

const heading = (page: Page) => dialog(page).locator("h2");
const field = (page: Page) => dialog(page).getByLabel("Repository");
const today = (page: Page) => page.evaluate(() => new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }));

/**
 * On the picker: asks for the repository, and waits for the question. The box "Open read only", which is ticked for a
 * public repository, is unticked: these tests change the project. What it does is in read_only_project.spec.ts
 */
async function ask(page: Page, text: string) {
    await pickerEntry(page, "GitHub Repository").click();
    await expect(field(page)).toBeFocused();
    await field(page).fill(text);
    await dialog(page).getByLabel("Open read only").uncheck();
    await press(page, "Open");
}

/** On the project that opens: reads the notice, and acknowledges it */
async function acknowledge(page: Page) {
    await expect(page).toHaveURL(/url=browser%3A[0-9a-f-]{36}&title=/);
    await expect(heading(page)).toHaveText("Where the files of this browser project are");
    await press(page, "I understand");
    await expect(dialog(page)).toHaveCount(0);
    await waitForProject(page);
}

/** What the store has about the one project that is there */
const stored = (page: Page) => page.evaluate(async () => {
    const store = await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects");
    const read = async (folder: FileSystemDirectoryHandle, name: string) => JSON.parse(await (await (await folder.getFileHandle(name)).getFile()).text());
    for await (const project of (store as any).values()) {
        return { record: await read(project, "project.json"), origin: await read(project, "origin.json") };
    }
    throw new Error("No project");
});

/**
 * Asks for `text`, and expects the refusal with `sentence`, nothing kept, and the picker again.
 * `status`: of an answer that the browser itself notes as an error on the console
 */
async function refused(page: Page, problems: Problems, text: string, sentence: string | RegExp, status?: number | "lost") {
    await ask(page, text);
    await expect(heading(page)).toHaveText(`${text} was not opened`);
    await expect(dialog(page)).toContainText(sentence);
    await expect(dialog(page)).toContainText("Nothing of it was kept.");
    expect(await kept(page)).toEqual(NOTHING);
    await press(page, "Close");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator("#phrase")).toBeFocused();
    await expect(page).toHaveURL(/editor\.html#?$/);
    expect(problems.errors.splice(0)).toEqual(status === undefined ? [] :
        [expect.stringMatching(status === "lost" ? /^Failed to load resource: net::ERR_CONNECTION_RESET \(https:\/\/raw\.githubusercontent\.com\// :
            new RegExp(`^Failed to load resource: the server responded with a status of ${status} \\(.*\\) \\(https://(api\\.github|raw\\.githubusercontent)\\.com/`))]);
}

test("by owner/name, from the picker: what is said first, the files, where they came from, and the picker after a reload", async ({ page, github }) => {
    github.serve(SITE);
    await openPicker(page);
    await pickerEntry(page, "GitHub Repository").click();
    await expect(heading(page)).toHaveText("Open a GitHub repository");
    await expect(field(page)).toBeFocused();
    // Said before anything is fetched
    for (const text of ["The files are fetched from GitHub by this browser.", "kept inside this browser, for this site: not in a folder on your disk, and they are not sent anywhere else",
        "Nothing can be saved back to GitHub from here yet.", "A public repository is opened without a token.", "does not sign in"]) {
        await expect(dialog(page)).toContainText(text);
    }
    // What is no address of a repository is refused with a sentence, and nothing is asked for
    for (const [text, problem] of [["", "Name a repository."], ["example-repo", "owner/name"], ["https://example.com/a/b", "https://github.com/"], ["a b/c", "user or organisation"],
        [`${OWNER}/${REPO}@a..b`, "branch, tag or commit"], [`https://github.com/${OWNER}/${REPO}/issues`, "/tree/branch"]] as const) {
        await field(page).fill(text);
        await press(page, "Open");
        await expect(dialog(page).getByRole("alert")).toContainText(problem);
        await expect(field(page)).toBeFocused();
    }
    expect(github.asked).toEqual([]);
    // Not read only, which it would be as the box is at first: this test changes a file below
    await dialog(page).getByLabel("Open read only").uncheck();
    await field(page).fill(` ${OWNER}/${REPO} `);
    await page.keyboard.press("Enter");
    await acknowledge(page);
    await expect(indicator(page)).toHaveText("Browser project");
    await expect.poll(() => fileList(page)).toEqual(FILES);
    await gotoFile(page, "/src/main.js");
    expect((await activeSession(page)).value).toBe("console.log('hello');\n");
    await gotoFile(page, "/src/naïve file #1.txt");
    expect((await activeSession(page)).value).toBe("café\n");

    // One request for the commit, one for the list, one for each file, all of that commit
    expect(github.urls.slice(0, 2)).toEqual([commitUrl(), TREE]);
    expect(github.urls.slice(2).sort()).toEqual(SITE.map(({ path }) => raw(path)).sort());
    expect(github.asked[0]!.headers.accept).toBe("application/vnd.github.sha");

    const origin = `From github.com/${OWNER}/${REPO}, default branch, commit ${COMMIT.slice(0, 7)}, fetched ${await today(page)}.`;
    await indicator(page).click();
    await expect(heading(page)).toHaveText("Where the files of this browser project are");
    await expect(dialog(page).locator("#zip-origin")).toHaveText(origin);
    await expect(dialog(page)).toContainText("Nothing that you change here is saved back to GitHub.");
    await expect(dialog(page).getByRole("button")).toHaveText(["Download as Zip…", "Convert to Local Folder…", "Remove this project…", "Close"]);
    await press(page, "Close");

    // What is kept: beside the files, with the id of every file as it was fetched
    const { record, origin: file } = await stored(page);
    expect(record).toMatchObject({ name: REPO, hasZip: false, source: { kind: "github", owner: OWNER, repo: REPO, ref: "", commit: COMMIT, fetched: file.fetched } });
    expect(file).toMatchObject({ version: 1, host: "github.com", owner: OWNER, repo: REPO, ref: null, commit: COMMIT, leftOut: [] });
    expect(file.files).toEqual(["README.md", "empty.txt", "src/main.js", "src/naïve file #1.txt"].map((path) => {
        const { data } = SITE.find((entry) => entry.path === path)!;
        return { path, sha: blobSha(data), size: bytesOf(data).length, executable: false };
    }));
    expect((await kept(page)).files.filter((name) => !name.includes("/files/")).map((name) => name.split("/").pop()).sort()).toEqual(["origin.json", "project.json"]);
    // Like any project, it is not trusted
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => /trust/i.test(key) && /browser:/.test(localStorage.getItem(key) ?? "")))).toEqual([]);

    // An edit stays, and the picker knows the project and where it is from
    await edit(page, "/README.md", "mine\n");
    const address = page.url();
    const before = github.asked.length;
    await page.goto("/editor.html");
    const entry = pickerEntry(page, REPO);
    await expect(entry).toHaveText(`${REPO} (${origin[0]!.toLowerCase()}${origin.slice(1, -1)})`);
    await page.reload();
    await expect(entry).toHaveText(`${REPO} (${origin[0]!.toLowerCase()}${origin.slice(1, -1)})`);
    await entry.click();
    await expect(page).toHaveURL(address);
    await waitForProject(page);
    await gotoFile(page, "/README.md");
    expect((await activeSession(page)).value).toBe("mine\n");
    // Opening it again asks GitHub for nothing
    expect(github.asked.length).toBe(before);
});

test("by the address of a branch, over an open project: a tab of its own, and links and submodules are left out and listed", async ({ page, context, github }) => {
    github.serve(SITE_WITH_MORE, "feature/one");
    await openProject(page, "scratch:");
    await runCommand(page, OPEN);
    await expect(field(page)).toBeFocused();
    await field(page).fill(`https://github.com/${OWNER}/${REPO}/tree/feature/one`);
    await press(page, "Open");
    await expect(heading(page)).toHaveText(REPO);
    await expect(dialog(page)).toContainText("The repository is fetched. A project is open in this tab, so it gets a tab of its own.");
    await expect(dialog(page)).toContainText("2 things in the repository are not in the project: jZed leaves out links to other files and submodules");
    await expect(dialog(page).locator("li")).toHaveText(["latest (link)", "vendor/lib (submodule)"]);
    const [tab] = await Promise.all([context.waitForEvent("page"), press(page, "Open in a new tab")]);
    await expect(dialog(page)).toHaveCount(0);
    await acknowledge(tab);
    await expect.poll(() => fileList(tab)).toEqual(FILES);
    await indicator(tab).click();
    await expect(dialog(tab).locator("#zip-origin")).toHaveText(`From github.com/${OWNER}/${REPO}, branch or tag feature/one, commit ${COMMIT.slice(0, 7)}, fetched ${await today(tab)}.`);
    await press(tab, "Close");
    expect(github.urls[0]).toBe(commitUrl("feature/one"));
    // Neither the link nor the submodule was asked for
    expect(github.urls.slice(2).sort()).toEqual(SITE.map(({ path }) => raw(path)).sort());
    const { record, origin } = await stored(tab);
    expect(record.source).toMatchObject({ ref: "feature/one", commit: COMMIT });
    expect(origin).toMatchObject({ ref: "feature/one", leftOut: [{ path: "latest", kind: "link" }, { path: "vendor/lib", kind: "submodule" }] });
    await tab.close();
});

test("only the user can run the command, and a second repository of the same name gets a name of its own", async ({ page, github }) => {
    github.serve(SITE);
    github.serve(SITE, "v1");
    await openPicker(page);
    await ask(page, `${OWNER}/${REPO}`);
    await acknowledge(page);
    expect(await page.evaluate((name) => {
        const command = window.zed!.getService("command");
        return [command.lookup(name).userOnly, command.lookup(name).readOnly];
    }, OPEN)).toEqual([true, true]);
    await page.goto("/editor.html");
    await ask(page, `${OWNER}/${REPO}@v1`);
    await acknowledge(page);
    await page.goto("/editor.html");
    await expect(pickerEntry(page, REPO)).toHaveText([new RegExp(`^${REPO} \\(2\\) \\(from github\\.com/${OWNER}/${REPO}, branch or tag v1, commit 1a2b3c4, `),
        new RegExp(`^${REPO} \\(from github\\.com/${OWNER}/${REPO}, default branch, commit 1a2b3c4, `)]);
});

test("download as zip works on it", async ({ page, github }) => {
    // Without the browser's dialog for saving, which cannot be automated, the zip is a download
    await page.addInitScript(() => {
        delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
    github.serve(SITE_WITH_MORE);
    await openPicker(page);
    await ask(page, `${OWNER}/${REPO}`);
    // On the picker the list of what was left out is shown before the project opens
    await expect(dialog(page).locator("li")).toHaveText(["latest (link)", "vendor/lib (submodule)"]);
    await press(page, "Open the project");
    await acknowledge(page);
    await edit(page, "/README.md", "changed here\n");
    await runCommand(page, "Project:Download As Zip");
    await expect(heading(page)).toHaveText("The zip is ready");
    const [file] = await Promise.all([page.waitForEvent("download"), press(page, "Download")]);
    await expect(heading(page)).toHaveText("Downloaded");
    expect(file.suggestedFilename()).toBe(REPO + ".zip");
    const files = await openZip(new Blob([new Uint8Array(readFileSync(await file.path()))]));
    expect(files.map(({ path }) => path)).toEqual(FILES.map((path) => path.slice(1)));
    const text = async (path: string) => new TextDecoder().decode(await files.find((entry) => entry.path === path)!.read());
    expect([await text("README.md"), await text("src/main.js")]).toEqual(["changed here\n", "console.log('hello');\n"]);
    await press(page, "Close");
    // The record of where it came from is no file of the project
    expect(files.some(({ path }) => /origin\.json|project\.json/.test(path))).toBe(false);
});

test("a repository that is not there or private, and one that GitHub has under another address", async ({ page, github, problems }) => {
    github.answers.set(commitUrl(), { status: 404, body: '{"message":"Not Found"}' });
    github.answers.set(commitUrl("no-such"), { status: 404, body: '{"message":"Not Found"}' });
    await openPicker(page);
    await refused(page, problems, `${OWNER}/${REPO}`, "GitHub has no public repository with this name. It may be private, or the name may be spelled another way.", 404);
    await refused(page, problems, `${OWNER}/${REPO}@no-such`, "or the repository has no branch, tag or commit called no-such. To open a private repository, tick", 404);
    expect(github.urls).toEqual([commitUrl(), commitUrl("no-such")]);
    // A redirect is not followed: `problems` would see a request to another host
    github.answers.set(commitUrl(), { status: 301, headers: { location: "https://example.com/elsewhere" } });
    await refused(page, problems, `${OWNER}/${REPO}`, "The repository may have been renamed or moved: use its present address.");
    // "Change the address" leads back to the question, with what was typed
    await ask(page, `${OWNER}/${REPO}`);
    await press(page, "Change the address");
    await expect(field(page)).toHaveValue(`${OWNER}/${REPO}`);
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
});

test.describe("in another time zone", () => {
    test.use({ timezoneId: "Asia/Tokyo" });

    test("the limit on requests is said with the time when it can be tried again, on the user's clock", async ({ page, github, problems }) => {
        // Half an hour from now: never on another day than the test expects by more than the sentence allows
        const reset = Math.floor(Date.now() / 1000) + 1800;
        const whole = new Date(Math.ceil(reset / 60) * 60_000);
        const clock = whole.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" });
        github.answers.set(commitUrl(), {
            status: 403, body: '{"message":"API rate limit exceeded"}',
            headers: { "x-ratelimit-limit": "60", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) }
        });
        await openPicker(page);
        await refused(page, problems, `${OWNER}/${REPO}`, new RegExp("GitHub's limit on requests has been reached\\. For people who are not signed in it is 60 requests an hour, " +
            `counted for the network address that they share with others\\. It can be tried again after ${clock}( on \\d+ \\w+)?\\.`), 403);
        // Half way through the files, by the other host, which does not say when
        github.serve(SITE);
        github.answers.set(raw("src/main.js"), { status: 429, body: "", headers: { "retry-after": "600" } });
        await refused(page, problems, `${OWNER}/${REPO}`, /GitHub's limit on requests has been reached\..* It can be tried again after \d\d:\d\d/, 429);
    });
});

test("too many files, too many bytes and a list that is cut short are refused before any file is fetched", async ({ page, github, problems }) => {
    const many = Array.from({ length: 5_001 }, (_, i) => ({ path: `src/f${i}.txt`, data: "" }));
    github.serve([]);
    github.answers.set(TREE, { body: JSON.stringify(treeOf(many)) });
    await openPicker(page);
    await refused(page, problems, `${OWNER}/${REPO}`, "The repository has more than 5,000 files, the most that jZed opens.");
    const large = treeOf(SITE);
    github.answers.set(TREE, { body: JSON.stringify({ ...large, tree: large.tree.map((entry) => "size" in entry ? { ...entry, size: 60_000_000 } : entry) }) });
    await refused(page, problems, `${OWNER}/${REPO}`, "The repository's files are more than 200 MB together, the most that jZed opens.");
    github.answers.set(TREE, { body: JSON.stringify(treeOf(SITE, true)) });
    await refused(page, problems, `${OWNER}/${REPO}`, "The repository has more files than GitHub lists in one answer, so it cannot be opened here.");
    expect(github.urls.filter((url) => url.startsWith(RAW))).toEqual([]);
});

/** The list of the site's files, and one entry more, as it is */
const withEntry = (entry: object) => ({ ...treeOf(SITE), tree: [...treeOf(SITE).tree, entry] });

test("a hostile path in the list is refused, and nothing is fetched", async ({ page, github, problems }) => {
    github.serve([]);
    await openPicker(page);
    for (const [path, sentence] of [["../../outside.txt", "which could lead out of the project's folder. (../../outside.txt)"], ["/etc/passwd", "absolute path"],
        ["a\\b", "backslash"], ["src//a", "empty part"], ["a\u202eb\nc", "characters that cannot be shown"]] as const) {
        github.answers.set(TREE, { body: JSON.stringify(withEntry({ path, mode: "100644", type: "blob", sha: blobSha("x"), size: 1 })) });
        await refused(page, problems, `${OWNER}/${REPO}`, sentence);
    }
    // A link with such a path, too
    github.answers.set(TREE, { body: JSON.stringify(withEntry({ path: "../x", mode: "120000", type: "blob", sha: blobSha("README.md"), size: 9 })) });
    await refused(page, problems, `${OWNER}/${REPO}`, "which could lead out of the project's folder.");
    github.answers.set(TREE, { body: JSON.stringify({ sha: COMMIT, truncated: false, tree: [{ path: "a", mode: "100644", type: "blob", sha: "<img src=x onerror=alert(1)>", size: 1 }] }) });
    await refused(page, problems, `${OWNER}/${REPO}`, "GitHub sent an answer that jZed does not understand.");
    expect(github.urls.filter((url) => url.startsWith(RAW))).toEqual([]);
});

test("a file that fails half way leaves no project", async ({ page, github, problems }) => {
    github.serve(SITE);
    await openPicker(page);
    github.answers.set(raw("src/main.js"), { status: 404, body: "404: Not Found" });
    await refused(page, problems, `${OWNER}/${REPO}`, "A file of the repository could not be fetched: GitHub answered with the error 404. (src/main.js)", 404);
    // More bytes than the list states, fewer, and other content of the right size
    github.answers.set(raw("src/main.js"), { body: "console.log('hello');\n// and more" });
    await refused(page, problems, `${OWNER}/${REPO}`, "A file does not have the size that GitHub's list states. (src/main.js)");
    github.answers.set(raw("src/main.js"), { body: "console.log(" });
    await refused(page, problems, `${OWNER}/${REPO}`, "A file does not have the size that GitHub's list states. (src/main.js)");
    github.answers.set(raw("src/main.js"), { body: "console.log('HELLO');\n" });
    await refused(page, problems, `${OWNER}/${REPO}`, "A file is not what GitHub's list says it is. (src/main.js)");
    // The connection is lost
    github.answers.set(raw("src/main.js"), (route) => route.abort("connectionreset"));
    await refused(page, problems, `${OWNER}/${REPO}`, "GitHub could not be reached. This computer may be offline.", "lost");
    await page.reload();
    await expect(pickerEntry(page, REPO)).toHaveCount(0);
    expect(await kept(page)).toEqual(NOTHING);
    // And then it works
    github.serve(SITE);
    await ask(page, `${OWNER}/${REPO}`);
    await acknowledge(page);
    await expect.poll(() => fileList(page)).toEqual(FILES);
});

test("Cancel leaves no project", async ({ page, github }) => {
    github.serve(SITE);
    // One file does not arrive until the test lets it
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    github.answers.set(raw("src/main.js"), async (route) => {
        held++;
        await waiting;
        // The page has stopped the request by then
        await route.fulfill({ body: "console.log('hello');\n", headers: CORS }).catch(() => {});
    });
    await openPicker(page);
    await ask(page, `${OWNER}/${REPO}`);
    await expect(heading(page)).toHaveText(`Opening ${OWNER}/${REPO}`);
    await expect(dialog(page).locator("#zip-progress")).toContainText("Fetching from GitHub: ");
    await expect(dialog(page).locator("#zip-progress")).toContainText(" of 4 files");
    await expect.poll(() => held).toBe(1);
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator("#phrase")).toBeFocused();
    expect(await kept(page)).toEqual(NOTHING);
    release();
    await page.reload();
    await expect(pickerEntry(page, "GitHub Repository")).toBeVisible();
    await expect(pickerEntry(page, REPO)).toHaveCount(0);
    expect(await kept(page)).toEqual(NOTHING);

    // Escape while the commit is asked for
    let let2 = () => {};
    const waiting2 = new Promise<void>((resolve) => (let2 = resolve));
    github.answers.set(commitUrl(), async (route) => {
        held++;
        await waiting2;
        await route.fulfill({ body: COMMIT, headers: CORS }).catch(() => {});
    });
    await ask(page, `${OWNER}/${REPO}`);
    await expect(dialog(page).locator("#zip-progress")).toContainText("Asking GitHub for the list of files");
    await expect.poll(() => held).toBe(2);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    let2();
    expect(await kept(page)).toEqual(NOTHING);
    expect(github.urls.filter((url) => url === TREE)).toHaveLength(1);
});

test("the token that the old GitHub projects kept is removed at the start, and nothing of them is left to reach", async ({ page, github }) => {
    await page.addInitScript(() => {
        // Not in the frames of other sites, which have no storage
        try {
            if (!sessionStorage.getItem("planted")) {
                sessionStorage.setItem("planted", "1");
                localStorage.setItem("githubToken", JSON.stringify("ghp_0000000000000000000000000000000000000"));
            }
        } catch {
            // Such a frame
        }
    });
    await openPicker(page);
    expect(await page.evaluate(() => [localStorage.getItem("githubToken"), JSON.stringify(localStorage).includes("ghp_")])).toEqual([null, false]);
    expect(await page.evaluate(() => {
        const picker = window.zed!.getService("open_ui");
        return [typeof picker.github, typeof picker.githubAuth, typeof picker.githubRepository];
    })).toEqual(["undefined", "undefined", "function"]);
    await expect(pickerEntry(page, "Github Repository")).toHaveCount(0);
    // An address of the old kind opens nothing
    await page.goto("/editor.html?url=" + encodeURIComponent(`gh:${OWNER}/${REPO}:main`) + "&title=Old");
    await page.waitForTimeout(2000);
    expect(github.asked).toEqual([]);
});
