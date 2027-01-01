/**
 * What `Delete`, `Command-Backspace` and `Ctrl-Backspace` remove in the project
 * picker: the projects above "Open", and nothing else. Removing a local folder is
 * in local-folder.spec.ts, a shared session in shared_sessions.spec.ts, and the
 * question before a browser project goes in browser_project.spec.ts.
 */
import type { Page } from "@playwright/test";
import { expect, openPicker, openProject, pickerEntry, test, waitForProject } from "./fixtures";
import { dialog, press } from "./zip_files";

const KEYS = ["Delete", "Control+Backspace", "Meta+Backspace"];
const entries = (page: Page) => page.locator("#item-list a");
const everyLine = (page: Page) => page.locator("#item-list > *").allTextContents();
const active = (page: Page) => page.locator("#item-list a.active");
const recent = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.recentProjects || "[]") as { url: string }[]).map(({ url }) => url));

/** Opens Scratch, which makes it a recently opened project, and goes back to the picker */
async function withRecentScratch(page: Page, before?: () => Promise<unknown>) {
    await openPicker(page);
    await openProject(page, "scratch:");
    await expect.poll(() => recent(page)).toEqual(["scratch:"]);
    // The answer to the first-run question may not be stored yet when a page is left
    // this fast. The question would then be there again, and have the keyboard
    expect(await page.evaluate(() => window.zed!.getService("config").setPreference("showMenus", true))).toBe(true);
    await before?.();
    // A pointer that rests over the list would move the selection
    await page.mouse.move(0, 0);
    await page.goto("/editor.html");
    await expect(page.locator("#item-list .section").first()).toHaveText("Recently Opened");
    await expect(page.locator("#done")).toHaveCount(0);
    await expect(page.locator("#phrase")).toBeFocused();
}

test("with nothing selected, the keys take nothing from the list", async ({ page, problems }) => {
    await openPicker(page);
    await page.mouse.move(0, 0);
    await expect(entries(page).last()).toHaveText("Manual");
    const lines = await everyLine(page);
    await page.keyboard.type("zzzz");
    await expect(entries(page)).toHaveCount(0);
    for (const key of KEYS) {
        await page.keyboard.press(key);
    }
    // The list is drawn again from what is left of it
    for (let i = 0; i < 4; i++) {
        await page.keyboard.press("Backspace");
    }
    await expect(page.locator("#phrase")).toHaveValue("");
    await expect(entries(page).first()).toContainText("Scratch");
    expect(await everyLine(page)).toEqual(lines);
    expect(problems.errors).toEqual([]);
});

test("an entry that is always offered stays, and so does what was opened recently", async ({ page }) => {
    // With shared sessions on, their two entries are there too
    await withRecentScratch(page, () => page.evaluate(() => window.zed!.getService("config").setPreference("joinSessions", true)));
    const offered = ["Scratch", "Local Folder", "Browser Project", "Zip File", "GitHub Repository", "Join a shared session", "Shared sessions", "Configuration", "Manual"];
    await expect(entries(page)).toHaveText(["Scratch", ...offered].map((name) => new RegExp("^" + name)));
    const lines = await everyLine(page);
    for (const [i, name] of offered.entries()) {
        await page.keyboard.press("ArrowDown");
        await expect(active(page), name).toHaveText(new RegExp("^" + name));
        await expect(entries(page).nth(i + 1)).toHaveClass(/active/);
        for (const key of KEYS) {
            await page.keyboard.press(key);
            expect(await everyLine(page), `${key} on ${name}`).toEqual(lines);
            expect(await recent(page), `${key} on ${name}`).toEqual(["scratch:"]);
        }
    }
    await page.reload();
    await expect(entries(page)).toHaveCount(offered.length + 1);
    expect(await everyLine(page)).toEqual(lines);
});

for (const key of KEYS) {
    test(`${key} removes a recently opened project, and pressed again nothing more`, async ({ page }) => {
        await withRecentScratch(page);
        const count = await entries(page).count();
        await expect(active(page)).toHaveText("Scratch");
        await page.keyboard.press(key);
        await expect(entries(page)).toHaveCount(count - 1);
        expect(await recent(page)).toEqual([]);
        // Now the Scratch entry below "Open" is selected
        const lines = await everyLine(page);
        await expect(active(page)).toContainText("Scratch");
        await page.keyboard.press(key);
        expect(await everyLine(page)).toEqual(lines);
        await page.reload();
        await expect(entries(page)).toHaveCount(count - 1);
        await expect(page.locator("#item-list .section").first()).toHaveText("Open");
    });
}

test("a browser project that is not among the recent ones can still be removed", async ({ page }) => {
    await openPicker(page);
    await pickerEntry(page, "Browser Project").click();
    await dialog(page).getByLabel("Name").fill("Notes");
    await press(page, "Create");
    await press(page, "I understand");
    await waitForProject(page);
    await expect.poll(() => recent(page)).toHaveLength(1);
    await page.evaluate(() => localStorage.setItem("recentProjects", "[]"));
    await page.goto("/editor.html");
    await expect(active(page)).toContainText("Notes (browser project");
    await page.keyboard.press("Delete");
    await press(page, "Remove");
    await expect(pickerEntry(page, "Notes")).toHaveCount(0);
});
