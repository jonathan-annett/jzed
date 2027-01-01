/**
 * The readme of a project that was fetched from GitHub or unpacked from a zip
 * is shown when the project is opened for the first time, with its preview if
 * it is Markdown. After that the project's own remembered state rules.
 *
 * No test here asks GitHub, or any other site, for anything. The two hosts that
 * the editor fetches a repository from are played by the test, as in
 * github_repository.spec.ts: a request that the test did not expect is stopped
 * and fails the test. Which file is chosen is in unit/readme.test.ts.
 */
import type { BrowserContext, Page, Route } from "@playwright/test";
import { API, bytesOf, COMMIT, encodePath, OWNER, RAW, REPO, treeOf, type RepoEntry } from "../unit/support/github_repo.ts";
import type { RawEntry } from "../unit/support/zip_bytes.ts";
import { activeSession, expect, gotoFile, openPicker, pickerEntry, runCommand, test as base, waitForProject, type Problems } from "./fixtures";
import { dialog, fromPicker, press, projectId, upload, withoutFilePicker } from "./zip_files";

const CORS = { "access-control-allow-origin": "*" };
const START = "zed::start";

/** GitHub's two hosts, played: only what `serve` was given is answered */
class Github {
    private readonly answers = new Map<string, { body: string | Buffer; contentType: string }>();
    readonly unexpected: string[] = [];

    serve(entries: readonly RepoEntry[]) {
        this.answers.set(`${API}/repos/${OWNER}/${REPO}/commits/HEAD`, { body: COMMIT, contentType: "application/vnd.github.sha; charset=utf-8" });
        this.answers.set(`${API}/repos/${OWNER}/${REPO}/git/trees/${COMMIT}?recursive=1`, { body: JSON.stringify(treeOf(entries)), contentType: "application/json; charset=utf-8" });
        for (const { path, data } of entries) {
            this.answers.set(`${RAW}/${OWNER}/${REPO}/${COMMIT}/${encodePath(path)}`, { body: Buffer.from(bytesOf(data)), contentType: "text/plain; charset=utf-8" });
        }
    }

    async handle(route: Route) {
        const request = route.request();
        const answer = request.method() === "GET" ? this.answers.get(request.url()) : undefined;
        if (!answer) {
            this.unexpected.push(`${request.method()} ${request.url()}`);
            return route.abort();
        }
        return route.fulfill({ status: 200, body: answer.body, contentType: answer.contentType, headers: CORS });
    }
}

const test = base.extend<{ github: Github }>({
    // After `problems`, whose own stand-in for other hosts then never sees these two
    github: [async ({ context, problems }: { context: BrowserContext; problems: Problems }, use: (github: Github) => Promise<void>) => {
        void problems;
        const github = new Github();
        for (const host of [API, RAW]) {
            await context.route(host + "/**", (route) => github.handle(route));
        }
        await use(github);
        expect(github.unexpected, "requests to GitHub that the test did not expect").toEqual([]);
    }, { auto: true }]
});

const README = "# Read me first\n\nSome *words*.\n";
const CODE = { path: "src/main.js", data: "console.log('hello');\n" };
const WITH_README: RepoEntry[] = [{ path: "README.md", data: README }, CODE, { path: "docs/README.md", data: "# Deeper\n" }];

const field = (page: Page) => dialog(page).getByLabel("Repository");
const openReadOnly = (page: Page) => dialog(page).getByLabel("Open read only");
const preview = (page: Page) => page.frameLocator("#preview").locator("body");
const previewPane = (page: Page) => page.locator("#preview-wrapper");
const splitState = (page: Page) => page.evaluate(() => String(window.zed!.getService("state").get("split")));
const shown = (page: Page) => page.evaluate(() => window.zed!.getService("editor").getEditors().map((edit: any) => edit.getSession().filename as string));
const openFiles = (page: Page) => page.evaluate(() => Object.keys(window.zed!.getService("session_manager").getSessions()).filter((path) => !path.startsWith("zed::")).sort());
const filename = (page: Page) => activeSession(page).then((session) => session.filename);

/** What the store has about the one project that is there */
const record = (page: Page) => page.evaluate(async () => {
    const store = await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects");
    for await (const project of (store as any).values()) {
        return JSON.parse(await (await (await project.getFileHandle("project.json")).getFile()).text()) as Record<string, unknown>;
    }
    throw new Error("No project");
});

/** Whether the project that is open is trusted */
const trusted = (page: Page) => page.evaluate((address) => {
    const projects = JSON.parse(localStorage.getItem("zedTrustedProjects") ?? "{}") as Record<string, unknown>;
    return projects[address] === true;
}, "browser:" + projectId(page));

/** On the project that opens: reads the notice, and acknowledges it */
async function acknowledge(page: Page, kind: "browser" | "zip" = "browser") {
    await expect(page).toHaveURL(/url=browser%3A[0-9a-f-]{36}&title=/);
    await expect(dialog(page).locator("h2")).toHaveText(`Where the files of this ${kind} project are`);
    await press(page, "I understand");
    await expect(dialog(page)).toHaveCount(0);
    await waitForProject(page);
}

/** From the picker, with the boxes as jZed sets them unless `readOnly` is false */
async function openRepository(page: Page, github: Github, entries: readonly RepoEntry[], readOnly = true) {
    github.serve(entries);
    await openPicker(page);
    await pickerEntry(page, "GitHub Repository").click();
    await expect(field(page)).toBeFocused();
    await field(page).fill(`${OWNER}/${REPO}`);
    await expect(openReadOnly(page)).toBeChecked();
    if (!readOnly) {
        await openReadOnly(page).uncheck();
    }
    await press(page, "Open");
    await acknowledge(page);
}

async function openZipProject(page: Page, entries: RawEntry[]) {
    await withoutFilePicker(page);
    await openPicker(page);
    await fromPicker(page, upload(entries));
    await acknowledge(page, "zip");
}

/** The editor has started, and what it does unasked at the start is over */
async function settled(page: Page) {
    await expect.poll(() => record(page).then((found) => "firstOpening" in found)).toBe(false);
    // Longer than opening a file of a few bytes and its preview takes
    await page.waitForTimeout(1500);
}

/** The readme is in the editor, and its preview beside it */
async function expectReadmeWithPreview(page: Page, path = "/README.md") {
    await expect.poll(() => filename(page)).toBe(path);
    await expect(preview(page).locator("h1")).toHaveText("Read me first", { timeout: 15_000 });
    await expect(preview(page).locator("em")).toHaveText("words");
    await expect(previewPane(page)).toBeVisible();
    expect(await splitState(page)).toBe("preview-0");
    expect(await shown(page)).toEqual([path]);
    expect((await activeSession(page)).value).toBe(README);
}

/** The start page is there, as before there was any of this */
async function expectStartPage(page: Page) {
    await settled(page);
    expect(await shown(page)).toEqual([START]);
    expect(await openFiles(page)).toEqual([]);
    await expect(previewPane(page)).toBeHidden();
    expect(await splitState(page)).not.toMatch(/^preview-/);
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator(".modal-view")).toHaveCount(0);
}

for (const readOnly of [true, false]) {
    test(`a repository with README.md opens with the readme and its preview, ${readOnly ? "read only as the box is at first" : "with the box unticked"}`, async ({ page, github }) => {
        await openRepository(page, github, WITH_README, readOnly);
        await expectReadmeWithPreview(page);
        // The one at the top, not the one in a folder
        await expect(preview(page)).not.toContainText("Deeper");
        expect(await openFiles(page)).toEqual(["/README.md"]);
        // Nothing was loosened for it: the project is as little trusted as any that was just fetched
        expect(await trusted(page)).toBe(false);
        // Noted in the project's record, and nowhere in its files; the files are as they were fetched
        const found = await record(page);
        expect(found).not.toHaveProperty("firstOpening");
        expect(found.readOnly).toBe(readOnly ? true : undefined);
        expect(found).toMatchObject({ revision: 0, changed: null });
        const session = await activeSession(page);
        expect(session.dirty).toBe(false);
        expect(await page.evaluate(() => !!window.zed!.getService("editor").getActiveEditor().getReadOnly())).toBe(readOnly);
    });
}

test("a repository with only readme.txt opens it as text, without a preview", async ({ page, github }) => {
    await openRepository(page, github, [{ path: "readme.txt", data: "plain words\n" }, CODE]);
    await expect.poll(() => filename(page)).toBe("/readme.txt");
    await settled(page);
    expect(await shown(page)).toEqual(["/readme.txt"]);
    expect((await activeSession(page)).value).toBe("plain words\n");
    await expect(previewPane(page)).toBeHidden();
    await expect(page.locator("#preview")).toHaveCount(0);
    expect(await splitState(page)).not.toMatch(/^preview-/);
});

// A project never has two names that differ only by case (the store refuses such a repository), so which of
// those is taken is in unit/readme.test.ts only
test("Markdown is preferred to text whatever the case of the names, and Markdown by another ending gets the preview too", async ({ page, github }) => {
    await openRepository(page, github, [{ path: "README", data: "no ending\n" }, { path: "readme.txt", data: "plain\n" }, { path: "ReadMe.markdown", data: README }, CODE], false);
    await expectReadmeWithPreview(page, "/ReadMe.markdown");
});

// As with "Open as Preview" in the menu of the file tree, which is there only for a file whose mode has a preview:
// the editor knows Markdown by the endings md and markdown, in small letters
for (const name of ["README.MD", "readme.mdown"]) {
    test(`${name} is the readme, and opens as text: the editor has no preview for a file of that ending`, async ({ page, github }) => {
        await openRepository(page, github, [{ path: name, data: README }, { path: "readme.rst", data: "other\n" }, CODE]);
        await expect.poll(() => filename(page)).toBe("/" + name);
        await settled(page);
        expect(await shown(page)).toEqual(["/" + name]);
        expect((await activeSession(page)).value).toBe(README);
        expect(await page.evaluate((path) => window.zed!.getService("handlers").handlesFile("preview", path), "/" + name)).toBe(false);
        await expect(previewPane(page)).toBeHidden();
        await expect(page.locator("#preview")).toHaveCount(0);
        expect(await splitState(page)).not.toMatch(/^preview-/);
    });
}

test("a user who is faster keeps the bar that was opened: the readme is not shown under it", async ({ page, github }) => {
    await openRepository(page, github, WITH_README, false);
    // Whichever comes first, the bar stays and takes what is typed
    await page.keyboard.press("Control+e");
    const input = page.locator("#gotoinput");
    await expect(input).toBeVisible();
    await input.pressSequentially("/src/main.js", { delay: 60 });
    await page.waitForTimeout(1500);
    await expect(input).toBeVisible();
    await expect(input).toHaveValue("/src/main.js");
    await expect(page.locator("#gotohint")).toContainText("Return");
    await page.keyboard.press("Enter");
    await expect.poll(() => filename(page)).toBe("/src/main.js");
    await settled(page);
    expect(await filename(page)).toBe("/src/main.js");
});

test("a repository without a readme at its top shows the start page, also if a folder has one", async ({ page, github }) => {
    await openRepository(page, github, [CODE, { path: "docs/README.md", data: "# Deeper\n" }, { path: "README.md.txt", data: "not one\n" }]);
    await expectStartPage(page);
    expect(await record(page)).not.toHaveProperty("firstOpening");
});

test("a readme that cannot be read leaves the start page, and nothing is said", async ({ page, github }) => {
    // Not text: the editor refuses to open it
    await openRepository(page, github, [{ path: "README.md", data: new Uint8Array([0x23, 0x20, 0xff, 0xfe, 0xc3, 0x28, 0x0a]) }, CODE]);
    await expectStartPage(page);
    await expect(page.locator("#data-notices")).toBeHidden();
});

test("the second opening does not bring the readme back: what the project remembers rules, after a reload and from the picker", async ({ page, github }) => {
    await openRepository(page, github, WITH_README, false);
    await expectReadmeWithPreview(page);
    const address = page.url();

    // The user goes on to another file, and closes the preview
    await gotoFile(page, "/src/main.js");
    await runCommand(page, "Split:One");
    await expect(previewPane(page)).toBeHidden();
    expect(await shown(page)).toEqual(["/src/main.js"]);
    // What is open is written down every few seconds
    await expect.poll(() => page.evaluate(() => JSON.stringify(window.zed!.getService("state").get("session.current"))), { timeout: 10_000 }).toBe('["/src/main.js"]');
    await page.waitForTimeout(3000);

    await page.reload();
    await waitForProject(page);
    await expect.poll(() => filename(page)).toBe("/src/main.js");
    await page.waitForTimeout(1500);
    expect(await shown(page)).toEqual(["/src/main.js"]);
    await expect(previewPane(page)).toBeHidden();

    await page.goto("/editor.html");
    await pickerEntry(page, REPO).click();
    await expect(page).toHaveURL(address);
    await waitForProject(page);
    await expect.poll(() => filename(page)).toBe("/src/main.js");
    await page.waitForTimeout(1500);
    expect(await shown(page)).toEqual(["/src/main.js"]);
    await expect(previewPane(page)).toBeHidden();
});

test("a project that is left on its readme opens on it again as any remembered file does, and the preview does not come back unasked: the project is not trusted", async ({ page, github }) => {
    await openRepository(page, github, WITH_README);
    await expectReadmeWithPreview(page);
    await expect.poll(() => page.evaluate(() => JSON.stringify(window.zed!.getService("state").get("session.current"))), { timeout: 10_000 }).toBe('["/README.md"]');
    await page.waitForTimeout(3000);

    await page.reload();
    await waitForProject(page);
    await expect.poll(() => filename(page)).toBe("/README.md");
    await page.waitForTimeout(1500);
    // The rule of preview.js for a project that is not trusted, which was there before and is not changed
    expect(await trusted(page)).toBe(false);
    await expect(previewPane(page)).toBeHidden();
    expect(await splitState(page)).not.toMatch(/^preview-/);
});

test("a zip with README.md at its top opens with the readme and its preview, once", async ({ page }) => {
    await openZipProject(page, [{ name: "README.md", data: README }, { name: "docs/README.md", data: "# Deeper\n" }, { name: "js/a.js", data: "var a;\n" }]);
    await expectReadmeWithPreview(page);
    await expect(preview(page)).not.toContainText("Deeper");
    expect(await trusted(page)).toBe(false);
    expect(await record(page)).not.toHaveProperty("firstOpening");
    expect(await record(page)).toMatchObject({ revision: 0, changed: null, source: { kind: "zip" } });

    await gotoFile(page, "/js/a.js");
    await runCommand(page, "Split:One");
    await expect.poll(() => page.evaluate(() => JSON.stringify(window.zed!.getService("state").get("session.current"))), { timeout: 10_000 }).toBe('["/js/a.js"]');
    await page.waitForTimeout(3000);
    await page.reload();
    await waitForProject(page);
    await expect.poll(() => filename(page)).toBe("/js/a.js");
    await page.waitForTimeout(1500);
    expect(await shown(page)).toEqual(["/js/a.js"]);
    await expect(previewPane(page)).toBeHidden();
});

test("a zip whose only readme is in a folder shows the start page", async ({ page }) => {
    await openZipProject(page, [{ name: "docs/README.md", data: "# Deeper\n" }, { name: "js/a.js", data: "var a;\n" }]);
    await expectStartPage(page);
});

test("a new browser project, which is made with a readme, shows the start page as before", async ({ page }) => {
    await openPicker(page);
    await pickerEntry(page, "Browser Project").click();
    await dialog(page).getByLabel("Name").fill("Notes");
    await press(page, "Create");
    await expect(page).toHaveURL(/url=browser%3A[0-9a-f-]{36}&title=/);
    await expect(dialog(page).locator("h2")).toHaveText("Where the files of this browser project are");
    await press(page, "I understand");
    await waitForProject(page);
    expect(await record(page)).toMatchObject({ source: { kind: "new" } });
    expect(await record(page)).not.toHaveProperty("firstOpening");
    await page.waitForTimeout(1500);
    expect(await shown(page)).toEqual([START]);
    expect(await openFiles(page)).toEqual([]);
    await expect(previewPane(page)).toBeHidden();
});

// Tests and users take the project for open when the editor is there. A write of the record that came by itself
// after that would make "the record as it was" a matter of the moment
for (const kind of ["repository", "zip"] as const) {
    test(`the record of a ${kind} project is settled before its file system is there: nothing writes it by itself afterwards`, async ({ page, github }) => {
        await page.addInitScript(() => {
            const writes: { name: string; projectOpen: boolean }[] = (window as any).recordWrites = [];
            const proto = FileSystemFileHandle.prototype as any;
            const real = proto.createWritable;
            proto.createWritable = function (this: FileSystemFileHandle, ...values: unknown[]) {
                let projectOpen = false;
                try {
                    projectOpen = !!(window as any).zed?.getService("fs");
                } catch {
                    // No file system yet
                }
                writes.push({ name: this.name, projectOpen });
                return real.apply(this, values);
            };
        });
        if (kind === "zip") {
            await openZipProject(page, [{ name: "README.md", data: README }, { name: "js/a.js", data: "var a;\n" }]);
        } else {
            await openRepository(page, github, WITH_README);
        }
        // As soon as the editor is there, the note is gone
        expect(await record(page)).not.toHaveProperty("firstOpening");
        const before = JSON.stringify(await record(page));
        await expectReadmeWithPreview(page);
        await page.waitForTimeout(1500);
        expect(JSON.stringify(await record(page))).toBe(before);
        const writes = await page.evaluate(() => (window as any).recordWrites as { name: string; projectOpen: boolean }[]);
        // Written once on this page, to take the note out, and that before the project had a file system
        expect(writes.filter(({ name }) => name === "project.json")).toEqual([{ name: "project.json", projectOpen: false }]);
    });
}
