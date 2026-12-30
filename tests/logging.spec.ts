/**
 * What the editor says in the console: nothing in passing, unless debugging is
 * asked for, and errors as errors.
 */
import type { Page } from "@playwright/test";
import { test, expect, openPicker, openProject, waitForProject, gotoFile, runCommand } from "./fixtures";
import { writeFile, writeUserConfig } from "./extension";

function listen(page: Page) {
    const messages: Array<{ type: string; text: string }> = [];
    page.on("console", (message) => {
        // (The development server's own lines)
        if (!message.text().startsWith("[vite]")) {
            messages.push({ type: message.type(), text: message.text() });
        }
    });
    return messages;
}

test("starting and using the editor writes nothing to the console", async ({ page }) => {
    const messages = listen(page);
    await openPicker(page);
    await page.waitForLoadState("networkidle");
    expect(messages).toEqual([]);

    await openProject(page, "scratch:");
    await gotoFile(page, "/a.js");
    await page.keyboard.insertText("var a = 1;");
    // Checking and indexing follow a change after a pause
    await page.waitForTimeout(2000);
    expect(messages).toEqual([]);
});

test("?debug turns the routine messages on for the tab, debug=0 off", async ({ page }) => {
    const messages = listen(page);
    const said = (text: string) => messages.filter((message) => message.text === text).length;
    await page.goto("/editor.html?debug");
    await page.locator("#done").click();
    await expect(page.locator("#item-list")).toBeVisible();
    expect(said("Loaded eventbus")).toBe(1);
    // An address the application writes itself does not say it again
    await page.goto("/editor.html?url=scratch:&title=Test");
    await waitForProject(page);
    expect(said("Loaded eventbus")).toBe(2);
    await expect.poll(() => said("App started")).toBe(2);

    await page.goto("/editor.html?url=scratch:&title=Test&debug=0");
    await waitForProject(page);
    expect(said("Loaded eventbus")).toBe(2);
});

test("what the user's script says is shown, and its errors are errors", async ({ page, problems }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await writeFile(page, "configfs", "/say.js", `module.exports = function() {
        console.log("said in passing");
        console.error("said as an error");
    };`);
    await writeUserConfig(page, `{ imports: ["/default.json"], commands: { "User:Say": { scriptUrl: "/say.js" } } }`);
    const messages = listen(page);
    await runCommand(page, "User:Say");
    await expect.poll(() => messages.map((message) => message.type + " " + message.text)).toEqual(
        expect.arrayContaining(["log [Sandbox] said in passing ", "error [Sandbox] said as an error "])
    );
    expect(problems.errors).toHaveLength(1);
    problems.errors.length = 0;
});

test("an error the editor logs is an error", async ({ page, problems }) => {
    await openProject(page, "scratch:");
    const messages = listen(page);
    await page.evaluate(() => console.error("broken"));
    await expect.poll(() => messages).toEqual([{ type: "error", text: "broken" }]);
    problems.errors.length = 0;
});
