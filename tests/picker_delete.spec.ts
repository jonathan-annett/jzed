/**
 * The keys that remove an entry of the project picker, and what they remove: the
 * projects above "Open", and nothing else. `Command-Backspace` and `Command-Delete`
 * on a Mac, `Ctrl-Delete` and `Ctrl-Backspace` everywhere; `Delete` and `Backspace`
 * alone only edit the filter's text. Removing a local folder is
 * in local-folder.spec.ts, a shared session in shared_sessions.spec.ts, and the
 * question before a browser project goes in browser_project.spec.ts.
 *
 * And the "x" at the right of each entry that can be removed, which does the same.
 */
import type { Page } from "@playwright/test";
import { expect, openPicker, openProject, pickerEntry, test, waitForProject } from "./fixtures";
import { dialog, press } from "./zip_files";

const EVERYWHERE = ["Control+Delete", "Control+Backspace"];
const MAC_ONLY = ["Meta+Delete", "Meta+Backspace"];
// These remove nothing anywhere
const OTHERS = ["Delete", "Shift+Delete", "Alt+Delete", "Shift+Backspace", "Alt+Backspace", "Control+Shift+Delete", "Control+Alt+Delete"];
const SYSTEMS = [
    { system: "on a Mac", platform: "MacIntel", remove: [...EVERYWHERE, ...MAC_ONLY], keep: OTHERS },
    { system: "elsewhere", platform: "Linux x86_64", remove: EVERYWHERE, keep: [...OTHERS, ...MAC_ONLY] }
];
const ALL_KEYS = [...EVERYWHERE, ...MAC_ONLY, ...OTHERS];
const asSystem = (page: Page, platform: string) => page.addInitScript((value) => Object.defineProperty(navigator, "platform", { get: () => value }), platform);
const entries = (page: Page) => page.locator("#item-list a");
const everyLine = (page: Page) => page.locator("#item-list > *").allTextContents();
const active = (page: Page) => page.locator("#item-list a.active");
const recent = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.recentProjects || "[]") as { url: string }[]).map(({ url }) => url));

/** Makes a browser project "Notes" that is not among the recently opened ones, and goes back to the picker */
async function withBrowserProject(page: Page) {
    await openPicker(page);
    await pickerEntry(page, "Browser Project").click();
    await dialog(page).getByLabel("Name").fill("Notes");
    await press(page, "Create");
    await press(page, "I understand");
    await waitForProject(page);
    await expect.poll(() => recent(page)).toHaveLength(1);
    await page.evaluate(() => localStorage.setItem("recentProjects", "[]"));
    await page.mouse.move(0, 0);
    await page.goto("/editor.html");
    await expect(active(page)).toContainText("Notes (browser project");
}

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

for (const { system, platform, remove, keep } of SYSTEMS) {
    test(`${system}, with nothing selected the keys take nothing from the list`, async ({ page, problems }) => {
        await asSystem(page, platform);
        await openPicker(page);
        await page.mouse.move(0, 0);
        await expect(entries(page).last()).toHaveText("Manual");
        const lines = await everyLine(page);
        await page.keyboard.type("zzzz");
        await expect(entries(page)).toHaveCount(0);
        for (const key of ALL_KEYS) {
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

    test(`${system}, an entry that is always offered stays, and so does what was opened recently`, async ({ page }) => {
        await asSystem(page, platform);
        // With shared sessions on, their two entries are there too
        await withRecentScratch(page, () => page.evaluate(() => window.zed!.getService("config").setPreference("joinSessions", true)));
        const offered = ["Scratch", "Local Folder", "Browser Project", "Zip File", "GitHub Repository", "Join a shared session", "Shared sessions", "Configuration", "Manual"];
        await expect(entries(page)).toHaveText(["Scratch", ...offered].map((name) => new RegExp("^" + name)));
        const lines = await everyLine(page);
        for (const [i, name] of offered.entries()) {
            await page.keyboard.press("ArrowDown");
            await expect(active(page), name).toHaveText(new RegExp("^" + name));
            await expect(entries(page).nth(i + 1)).toHaveClass(/active/);
            for (const key of ALL_KEYS) {
                await page.keyboard.press(key);
                expect(await everyLine(page), `${key} on ${name}`).toEqual(lines);
                expect(await recent(page), `${key} on ${name}`).toEqual(["scratch:"]);
            }
        }
        await page.reload();
        await expect(entries(page)).toHaveCount(offered.length + 1);
        expect(await everyLine(page)).toEqual(lines);
    });

    for (const key of remove) {
        test(`${system}, ${key} removes a recently opened project, and pressed again nothing more`, async ({ page }) => {
            await asSystem(page, platform);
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

    test(`${system}, no other key with Delete or Backspace removes a recently opened project`, async ({ page }) => {
        await asSystem(page, platform);
        await withRecentScratch(page);
        const lines = await everyLine(page);
        for (const key of [...keep, "Backspace"]) {
            await page.keyboard.press(key);
            expect(await everyLine(page), key).toEqual(lines);
            expect(await recent(page), key).toEqual(["scratch:"]);
        }
    });
}

for (const [key, caret, text] of [["Delete", 3, "Scrtch"], ["Backspace", 4, "Scrtch"]] as const) {
    test(`${key} in the middle of the filter's text takes out a character and removes nothing`, async ({ page }) => {
        await withRecentScratch(page);
        const lines = await everyLine(page);
        await page.keyboard.type("Scratch");
        await expect(active(page)).toHaveText("Scratch");
        await page.keyboard.press("Home");
        for (let i = 0; i < caret; i++) {
            await page.keyboard.press("ArrowRight");
        }
        await page.keyboard.press(key);
        await expect(page.locator("#phrase")).toHaveValue(text);
        expect(await recent(page)).toEqual(["scratch:"]);
        // The whole list again: nothing has left it
        await page.keyboard.press("End");
        for (let i = 0; i < text.length; i++) {
            await page.keyboard.press("Backspace");
        }
        await expect(page.locator("#phrase")).toHaveValue("");
        expect(await everyLine(page)).toEqual(lines);
    });
}

test("a browser project that is not among the recent ones can still be removed", async ({ page }) => {
    await withBrowserProject(page);
    await page.keyboard.press("Control+Delete");
    await press(page, "Remove");
    await expect(pickerEntry(page, "Notes")).toHaveCount(0);
});

test("Delete in the middle of the filter's text asks nothing about the selected browser project", async ({ page }) => {
    await withBrowserProject(page);
    // Asked and answered once, so that the question's code is there: it would then show at once
    await page.keyboard.press("Control+Delete");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.type("Notes");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await expect(active(page)).toContainText("Notes");
    await page.keyboard.press("Delete");
    await expect(page.locator("#phrase")).toHaveValue("Ntes");
    // Nothing is to happen: there is only time to wait for
    await page.waitForTimeout(500);
    await expect(dialog(page)).toHaveCount(0);
});

const crosses = (page: Page) => page.locator("#item-list button.remove");
const cross = (page: Page, name: string) => page.getByRole("button", { name: `Remove ${name} from this list`, exact: true });

/** The picker with these as the recently opened projects, the first one selected */
async function withRecent(page: Page, ...names: string[]) {
    await openPicker(page);
    expect(await page.evaluate(() => window.zed!.getService("config").setPreference("showMenus", true))).toBe(true);
    // Of no kind that the editor knows, so that removing one has nothing else to forget
    await page.evaluate((recentNames) => {
        localStorage.recentProjects = JSON.stringify(recentNames.map((name, i) => ({ name, url: `test-${i}:` })));
    }, names);
    await page.mouse.move(0, 0);
    await page.goto("/editor.html");
    await expect(page.locator("#item-list .section").first()).toHaveText("Recently Opened");
    await expect(page.locator("#phrase")).toBeFocused();
}

test("each entry that can be removed has an x with its name, and no other entry has one", async ({ page }) => {
    // A name is text, whatever is in it
    const names = ["One", '<img src=x onerror="window.hacked=1">'];
    await withRecent(page, ...names);
    await expect(crosses(page)).toHaveCount(names.length);
    for (const [i, name] of names.entries()) {
        await expect(cross(page, name)).toHaveCount(1);
        await expect(entries(page).nth(i)).toHaveText(name);
    }
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
    await expect(page.locator("#item-list button img")).toHaveCount(0);
    // Below "Open" there is none: not on Scratch, Local Folder, Configuration, Manual...
    expect(await page.locator("#item-list > *").evaluateAll((lines) => {
        const open = lines.findIndex((line) => line.textContent === "Open");
        return lines.slice(open).filter((line) => line.matches("button") || line.querySelector("button")).length;
    })).toBe(0);
    // Not a Tab stop: Tab moves the selection, and the filter keeps the keyboard
    for (const button of await crosses(page).all()) {
        await expect(button).toHaveAttribute("tabindex", "-1");
    }
    await page.keyboard.press("Tab");
    await expect(page.locator("#phrase")).toBeFocused();
    await expect(active(page)).toHaveText(names[1]!);
});

test("the x is at the right edge of its row, on the selected entry and the one under the pointer", async ({ page }) => {
    await withRecent(page, "One", "Two", "Three " + "long ".repeat(60));
    const list = await page.locator("#item-list").evaluate((el) => el.getBoundingClientRect().left + el.clientWidth);
    for (const [i, button] of (await crosses(page).all()).entries()) {
        const row = (await entries(page).nth(i).boundingBox())!;
        const box = (await button.boundingBox())!;
        const gap = row.x + row.width - (box.x + box.width);
        expect(gap).toBeGreaterThanOrEqual(2);
        expect(gap).toBeLessThanOrEqual(12);
        expect(Math.abs(row.x + row.width - list)).toBeLessThanOrEqual(2);
        expect(box.y).toBeGreaterThanOrEqual(row.y - 1);
        expect(box.y + box.height).toBeLessThanOrEqual(row.y + row.height + 1);
    }
    const shown = () => crosses(page).evaluateAll((buttons) => buttons.map((button) => Number(getComputedStyle(button).opacity) > 0));
    expect(await shown()).toEqual([true, false, false]);
    await page.keyboard.press("ArrowDown");
    expect(await shown()).toEqual([false, true, false]);
    await entries(page).nth(2).hover();
    await expect.poll(shown).toEqual([false, false, true]);
    // The x itself: the pointer on it selects its entry
    await cross(page, "One").hover();
    await expect(active(page)).toHaveText("One");
    await expect.poll(shown).toEqual([true, false, false]);
});

test("pointing at an entry's picture selects that entry", async ({ page }) => {
    await withRecent(page, "One", "Two");
    await entries(page).nth(1).locator("img").hover();
    await expect(active(page)).toHaveText("Two");
});

test("a click on the x removes that entry, opens nothing, and the picker goes on taking clicks", async ({ page }) => {
    await withRecent(page, "One", "Two", "Three");
    const address = page.url();
    await entries(page).nth(1).hover();
    await cross(page, "Two").click();
    await expect(cross(page, "Two")).toHaveCount(0);
    await expect(crosses(page)).toHaveCount(2);
    await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.recentProjects) as { name: string }[]).map(({ name }) => name))).toEqual(["One", "Three"]);
    expect(page.url()).toBe(address);
    await expect(page.locator("#phrase")).toBeFocused();
    await cross(page, "One").click();
    await expect(crosses(page)).toHaveCount(1);
    await pickerEntry(page, "Scratch").click();
    await waitForProject(page);
    expect(page.url()).toContain("url=scratch");
});

test("a double click on an x removes one entry, not also the one that moves up", async ({ page }) => {
    await withRecent(page, "One", "Two");
    await cross(page, "One").dblclick();
    await expect(crosses(page)).toHaveCount(1);
    await expect(cross(page, "Two")).toHaveCount(1);
    expect(await recent(page)).toEqual(["test-1:"]);
});

test("Return on an x that has the keyboard removes the entry and does not open one", async ({ page }) => {
    await withRecent(page, "One", "Two");
    const address = page.url();
    await cross(page, "Two").focus();
    await page.keyboard.press("Enter");
    await expect(crosses(page)).toHaveCount(1);
    await expect(cross(page, "One")).toHaveCount(1);
    await expect(page.locator("#phrase")).toBeFocused();
    expect(page.url()).toBe(address);
});

test("the x of a browser project asks as the keys do", async ({ page }) => {
    await withBrowserProject(page);
    await expect(crosses(page)).toHaveCount(1);
    await cross(page, "Notes").click();
    await expect(dialog(page)).toContainText("Remove this browser project?");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator("#phrase")).toBeFocused();
    await cross(page, "Notes").click();
    await press(page, "Remove");
    await expect(pickerEntry(page, "Notes")).toHaveCount(0);
    await expect(crosses(page)).toHaveCount(0);
    await pickerEntry(page, "Scratch").click();
    await waitForProject(page);
});

test.describe("on a touch screen", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("every x is shown, and a tap on one removes its entry", async ({ page }) => {
        await withRecent(page, "One", "Two");
        expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
        for (const button of await crosses(page).all()) {
            await expect(button).not.toHaveCSS("opacity", "0");
        }
        await cross(page, "Two").tap();
        await expect(crosses(page)).toHaveCount(1);
        await expect(cross(page, "One")).toHaveCount(1);
    });
});
