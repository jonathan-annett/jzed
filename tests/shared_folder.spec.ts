/**
 * A shared session whose holder announces more: the list of its folder, opening a
 * file by request, and what has reached its disk. The holder is the stand-in of
 * `unit/support/folder_holder.ts`. That everything stays as it was with a holder
 * without these is what the other `shared_*` tests show.
 */
import type { Page } from "@playwright/test";
import { activeSession, expect, gotoFile, runCommand, test, waitForProject } from "./fixtures";
import { fileList } from "./local_folder";
import { shared, sharedFolder } from "./session_relay";

const indicator = (page: Page) => page.locator("#session-status button");
const dialog = (page: Page) => page.locator("dialog");
const notices = (page: Page) => page.locator("#data-notices");
const tree = (page: Page) => page.locator("#file-tree");
const entry = (page: Page, name: string) => tree(page).locator("a.dynatree-title", { hasText: name });
/** What `ui.prompt` shows */
const said = (page: Page) => page.locator("#dialog");
const type = async (page: Page, text: string) => {
    await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().focus());
    await page.keyboard.type(text);
};
/** Until it has taken the focus, the tree opens nothing that is clicked in it */
async function showTree(page: Page) {
    await runCommand(page, "Navigate:File Tree");
    await expect(tree(page).locator("a.dynatree-title").first()).toBeFocused();
}
/** Asks the editor to open a file, as the tree does, without waiting for it */
const go = (page: Page, path: string) => page.evaluate((path) => {
    void window.zed!.getService("session_manager").go(path).catch(() => {});
}, path);

const FOLDER = { "a.txt": "one\n", "src/b.js": "var two;\n", "x.png": 10, "big.log": 2_000_000, ".git/config": "secret" };

test("the whole folder is listed, marked, and a file is opened by a click in the tree and edited live", async ({ page }) => {
    const { holder } = await sharedFolder(page, FOLDER, ["a.txt"]);
    await expect.poll(() => fileList(page)).toEqual(["/a.txt", "/big.log", "/src/b.js", "/x.png"]);
    expect(holder.asked).toEqual([]);
    await showTree(page);
    await expect(entry(page, "x.png")).toHaveText("x.png not text");
    await expect(entry(page, "big.log")).toHaveText("big.log too large");
    await expect(entry(page, "a.txt")).toHaveText("a.txt");
    await tree(page).locator(".dynatree-expander").first().click();
    await entry(page, "b.js").click();
    await expect.poll(() => activeSession(page)).toMatchObject({ filename: "/src/b.js", value: "var two;\n" });
    expect(holder.asked).toEqual(["src/b.js"]);
    await type(page, "// ");
    await expect.poll(() => holder.text("src/b.js")).toBe("// var two;\n");
    holder.files.get("src/b.js")!.insert(0, "x");
    await expect.poll(() => activeSession(page).then(({ value }) => value)).toBe("x// var two;\n");
    // A file that another program makes there
    holder.folder["new.txt"] = "new";
    holder.publish();
    await expect.poll(() => fileList(page)).toContain("/new.txt");
});

test("names of the list are text, and can neither hide nor break anything", async ({ page }) => {
    const { holder } = await sharedFolder(page, {}, [], { honours: false });
    holder.doc.transact(() => {
        holder.list.set("0", ["<img src=x onerror='window.hacked=1'>/a.txt", "&lt;b&gt;.txt", "__proto__/hacked", "constructor/prototype/hacked", "both", "both/inside", "../up", ".git/config", "a\u202eb"]
            .map((path) => [path, 1, "<b>"]));
        holder.meta.set("listInfo", { count: 9, cut: true });
    });
    await expect.poll(() => fileList(page)).toContain("/both/inside");
    await showTree(page);
    await expect(entry(page, "&lt;b&gt;.txt")).toBeVisible();
    await expect(entry(page, "__proto__")).toBeVisible();
    await expect(tree(page)).not.toContainText(/\.git|up/);
    await expect(tree(page).locator("img")).toHaveCount(0);
    expect(await page.evaluate(() => "hacked" in {})).toBe(false);
    await expect(notices(page)).toContainText("This folder has more files than are listed here.");
});

test("what cannot be opened says why, opens nothing, and the project goes on", async ({ page, problems }) => {
    const { holder } = await sharedFolder(page, FOLDER, ["a.txt"]);
    await gotoFile(page, "/a.txt");
    await expect.poll(() => fileList(page)).toContain("/x.png");
    for (const [path, message] of [["/x.png", "It is not a text file"], ["/big.log", "It is over 1 MB"]] as const) {
        await go(page, path);
        await expect(said(page)).toContainText(`Could not open ${path}`);
        await expect(said(page)).toContainText(message);
        await said(page).getByText("OK").click();
        await expect(page.locator("#dialog")).toHaveCount(0);
    }
    holder.meta.set("diskState", "lapsed");
    await go(page, "/src/b.js");
    await expect(said(page)).toContainText('"Allow access"');
    expect((await activeSession(page)).filename).toBe("/a.txt");
    expect(holder.files.size).toBe(1);
    problems.errors.length = 0;
});

test("no answer to a request ends with a message, and a second try works", async ({ page, problems }) => {
    const { holder } = await sharedFolder(page, FOLDER);
    await expect.poll(() => fileList(page)).toContain("/src/b.js");
    holder.slow = true;
    await page.clock.install();
    await go(page, "/src/b.js");
    await expect.poll(() => holder.requests.size).toBe(1);
    await page.clock.runFor(14_000);
    expect(holder.requests.size).toBe(1);
    await page.clock.runFor(1_500);
    await expect(said(page)).toContainText("The other computer did not answer the request for this file.");
    await expect.poll(() => holder.requests.size).toBe(0);
    await said(page).getByText("OK").click();
    holder.slow = false;
    await go(page, "/src/b.js");
    await expect.poll(() => holder.text("src/b.js")).toBe("var two;\n");
    await page.clock.runFor(1_000);
    await expect.poll(() => activeSession(page).then(({ filename }) => filename)).toBe("/src/b.js");
    problems.errors.length = 0;
});

test("'On disk' comes with the receipt, goes with the next key, and a failure is shown", async ({ page }) => {
    const { holder } = await sharedFolder(page, FOLDER, ["a.txt"]);
    await expect(indicator(page)).toHaveText("Shared");
    await gotoFile(page, "/a.txt");
    await expect(indicator(page)).toHaveText("Shared · not confirmed on disk");
    holder.save("a.txt");
    await expect(indicator(page)).toHaveText("On disk");
    for (const text of ["m", "\n"]) {
        const before = holder.text("a.txt");
        await type(page, text);
        await expect.poll(() => holder.text("a.txt")).not.toBe(before);
        await expect(indicator(page)).toHaveText("Shared · not confirmed on disk");
        // It stays so for as long as only the old receipt is there
        await page.waitForTimeout(700);
        await expect(indicator(page)).toHaveText("Shared · not confirmed on disk");
        holder.save("a.txt");
        await expect(indicator(page)).toHaveText("On disk");
    }
    holder.pending("a.txt");
    await expect(indicator(page)).toHaveText("Shared · not on disk yet");
    holder.fail("a.txt", "error", "<b>disk full</b>");
    await expect(indicator(page)).toHaveText("Not on disk");
    await indicator(page).click();
    await expect(page.locator("#detail")).toContainText("Something went wrong there. It says: “<b>disk full</b>”");
    holder.meta.set("diskState", "lapsed");
    await expect(indicator(page)).toHaveText("Not on disk · no access");
    holder.meta.set("diskState", "writable");
    holder.save("a.txt");
    await expect(indicator(page)).toHaveText("On disk");
    holder.line.socket.close();
    // Typed less than a minute ago
    await expect(indicator(page)).toHaveText("Not sent · other computer away");
});

test("the dialog counts the files instead of offering to get all; the command still does", async ({ page }) => {
    const { holder } = await sharedFolder(page, FOLDER, ["a.txt"]);
    await expect.poll(() => fileList(page)).toContain("/x.png");
    await indicator(page).click();
    await expect(page.locator("#folder-files")).toContainText("Files in the folder: 4. Files with their text in this session: 1.");
    await expect(page.locator("#all-files")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await runCommand(page, "Session:Get All Files");
    await expect(dialog(page)).toContainText("Get all files of this folder?");
    await expect(dialog(page)).not.toContainText("too large for a new device");
    await dialog(page).getByRole("button", { name: "Ask for all files" }).click();
    await expect.poll(() => holder.meta.get("pullAll")).toBe(true);
});

test("a search reads only what is shared, says so, and asks for nothing", async ({ page }) => {
    const { holder } = await sharedFolder(page, { "a.txt": "needle\n", "a.js": "needle\n", "b.js": "needle\n", "c.js": "needle\n" }, ["a.js"]);
    await expect.poll(() => fileList(page)).toContain("/c.js");
    // What "Find:Find In Project" does; `runCommand` waits for this very box to be gone
    await page.keyboard.press("Control+e");
    await page.locator("#gotoinput").pressSequentially("#needle");
    await expect(page.locator("#results")).toContainText("Project search: needle");
    await page.keyboard.press("Enter");
    await expect(notices(page)).toContainText("Only the files whose text is in the session are searched. 3 more of this folder are not.");
    await expect.poll(() => activeSession(page).then(({ value }) => value)).toMatch(/Found 1 results/);
    expect((await activeSession(page)).value).toContain("/a.js:1");
    expect(holder.asked).toEqual([]);
});

test("a project configuration that nobody has shared is neither read nor asked for", async ({ page }) => {
    const { holder } = await sharedFolder(page, { "zedconfig.json": '{"preferences":{"tabSize":7}}', "a.txt": "one" }, ["a.txt"]);
    await expect.poll(() => fileList(page)).toContain("/zedconfig.json");
    await gotoFile(page, "/a.txt");
    // The configuration is loaded all the same
    expect(await page.evaluate(() => window.zed!.getService("config").getPreference("joinSessions"))).toBe(true);
    expect(holder.asked).toEqual([]);
});

test("a holder without the features gets no new key and no request", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    await type(page, "x");
    await expect.poll(() => holder.text("a.txt")).toBe("xone\n");
    await expect(indicator(page)).toHaveText("Shared");
    await indicator(page).click();
    await expect(page.locator("#all-files")).toBeVisible();
    await expect(page.locator("#folder-files")).toBeHidden();
    expect(holder.meta.toJSON()).toEqual({ phoneSeen: true });
    expect(["list", "requests", "answers", "disk"].map((name) => holder.doc.getMap(name).size)).toEqual([0, 0, 0, 0]);
    await page.reload();
    await waitForProject(page);
    expect(await fileList(page)).toEqual(["/a.txt"]);
});
