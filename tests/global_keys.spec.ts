/**
 * The keys of commands that are not about the text work wherever the keyboard is
 * in the editor's own interface, not only in an editor.
 */
import type { Page } from "@playwright/test";
import { test, expect, openPicker, openProject, pickerEntry, gotoFile, activeSession, runCommand } from "./fixtures";
import { writeUserConfig } from "./extension";
import { dialog } from "./zip_files";

const prompt = (page: Page) => page.locator("#gotoinput");
const inTree = (page: Page) => page.evaluate(() => !!document.activeElement?.closest("#file-tree"));
const split = (page: Page) => page.evaluate(() => window.zed!.getService("state").get("split"));

async function focusTree(page: Page) {
    await page.keyboard.press("Alt+t");
    await expect.poll(() => inTree(page)).toBe(true);
}

/**
 * ACE takes the keyboard once more a moment after `focus()`. A prompt opened in
 * that moment, which only a script is fast enough for, is closed by it.
 */
const settled = (page: Page) => page.waitForTimeout(100);

/** Opens a prompt by its key, checks that it has the keyboard and closes it */
async function prompts(page: Page, key: string) {
    await page.keyboard.press(key);
    await expect(prompt(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(prompt(page)).toHaveCount(0);
    await settled(page);
}

for (const persistent of [false, true]) {
    test(`the global keys work in the ${persistent ? "persistent" : "transient"} file tree`, async ({ page }) => {
        await openProject(page, "scratch:");
        await gotoFile(page, "/a.txt");
        await page.keyboard.type("text");
        if (persistent) {
            await writeUserConfig(page, `{ preferences: { persistentTree: true } }`);
            await gotoFile(page, "/a.txt");
        }
        // Run a command, go to a file
        for (const key of ["Control+.", "Control+e"]) {
            await focusTree(page);
            await prompts(page, key);
        }
        // Splits
        await focusTree(page);
        await page.keyboard.press("Control+2");
        await expect.poll(() => split(page)).toBe("2-0");
        await focusTree(page);
        await page.keyboard.press("Control+1");
        await expect.poll(() => split(page)).toBe("1");
        // Keys that change the text stay with the text
        await settled(page);
        await gotoFile(page, "/a.txt");
        await focusTree(page);
        for (const key of ["Control+d", "Control+z", "Alt+ArrowUp"]) {
            await page.keyboard.press(key);
        }
        await page.waitForTimeout(300);
        expect((await activeSession(page)).value).toBe("text");
        // The command reference, which takes the editor
        await page.keyboard.press("F1");
        await expect.poll(async () => (await activeSession(page)).filename).toBe("zed::commands");
    });
}

test("the tree keeps its own keys", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        await fs.writeFile("/dir/b.txt", "b");
        await fs.writeFile("/a.txt", "a");
        await window.zed!.getService("goto").fetchFileList();
    });
    await gotoFile(page, "/a.txt");
    await focusTree(page);
    await page.keyboard.press("ArrowUp");
    await expect(page.locator("#file-tree a:focus")).toHaveText("dir");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await activeSession(page)).filename).toBe("/dir/b.txt");
    await focusTree(page);
    await page.keyboard.press("Escape");
    await expect(page.locator("#file-tree")).toBeHidden();
});

test("the global keys work with the keyboard on the menu bar, and in a split with nothing open", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await writeUserConfig(page, `{ preferences: { showMenus: true } }`);
    await gotoFile(page, "/a.txt");
    const file = page.locator("#main-menu > ul > li > a", { hasText: "File" });
    await expect(file).toBeVisible();
    // The editor takes the keyboard back a moment after the goto bar closes
    await page.waitForTimeout(200);
    await page.keyboard.press("F10");
    await expect(file).toBeFocused();
    await prompts(page, "Control+.");
    await page.keyboard.press("F10");
    await expect(file).toBeFocused();
    await page.keyboard.press("Control+2");
    await expect.poll(() => split(page)).toBe("2-0");
    await expect.poll(() => page.evaluate(() =>
        window.zed!.getService("editor").getActiveEditor().getSession().filename ?? null)).toBe(null);
    await settled(page);
    await prompts(page, "Control+.");
    await prompts(page, "Control+e");
});

test("the command prompt works in the project picker, and leaves the picker alone", async ({ page }) => {
    await openPicker(page);
    await expect(page.locator("#phrase")).toBeFocused();
    await prompts(page, "Control+.");
    await expect(page.locator("#phrase")).toBeFocused();
    // Return answers the prompt only: the picker does not open its entry too
    await runCommand(page, "Configuration:Preferences");
    await expect(page.locator("dialog").getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#item-list")).toBeVisible();
    await expect(page.locator("#phrase")).toBeFocused();
    expect(page.url()).not.toContain("url=scratch");
    // There is no project to go to a file of
    await page.keyboard.press("Control+e");
    await page.waitForTimeout(300);
    await expect(prompt(page)).toHaveCount(0);
});

test("on a Mac the menu shows no key for a new file, which the menu and the prompt still make", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }));
    await openProject(page, "scratch:");
    await page.evaluate(() => window.zed!.getService("config").setPreference("showMenus", true));
    await page.locator("#main-menu > ul > li > a", { hasText: "File" }).click();
    const entry = page.locator('#main-menu li[data-command="File:New"] > a');
    await expect(entry).toHaveText("New");
    await entry.click();
    await expect(prompt(page)).toBeFocused();
    await page.keyboard.press("Escape");
    // The command prompt, by the Mac's key
    await expect(prompt(page)).toHaveCount(0);
    await settled(page);
    await page.keyboard.press("Meta+.");
    await expect(prompt(page)).toBeFocused();
    await prompt(page).pressSequentially("File:New");
    await expect(page.locator("#results")).toContainText("File:New");
    await page.keyboard.press("Enter");
    // The goto bar, with the folder filled in
    await expect(prompt(page)).toHaveValue("/");
});

/*
 * The browser never gets a key that a command is bound to (the rule is in
 * app/js/keys.js). Each place is given: run command, goto, preferences, a split.
 */
const SAMPLE = ["Control+.", "Control+e", "Control+,", "Control+2"] as const;
type Sample = (typeof SAMPLE)[number];

/** Keeps every key press: after it, `defaultPrevented` says whether the browser would still do its own thing */
async function watchKeys(page: Page) {
    await page.addInitScript(() => {
        const seen: KeyboardEvent[] = [];
        Object.assign(window, { keysPressed: seen });
        window.addEventListener("keydown", (event) => {
            if (!["Control", "Shift", "Alt", "Meta"].includes(event.key)) {
                seen.push(event);
            }
        }, true);
    });
}

/** Presses a key, and says whether the browser was kept from doing its own thing with it */
async function prevented(page: Page, key: string) {
    const count = () => page.evaluate(() => (window as unknown as { keysPressed: KeyboardEvent[] }).keysPressed.length);
    const before = await count();
    await page.keyboard.press(key);
    await expect.poll(count).toBeGreaterThan(before);
    return page.evaluate(() => (window as unknown as { keysPressed: KeyboardEvent[] }).keysPressed.at(-1)!.defaultPrevented);
}

async function pressAndCheck(page: Page, key: string) {
    expect(await prevented(page, key), `${key} kept from the browser`).toBe(true);
}

const dialogs = (page: Page) => page.locator("dialog");

/** Nothing opened, nothing split */
async function nothingHappened(page: Page, dialogCount: number) {
    await page.waitForTimeout(200);
    await expect(prompt(page)).toHaveCount(0);
    await expect(dialogs(page)).toHaveCount(dialogCount);
    expect((await split(page)) ?? "1").toBe("1");
}

/** What a sample key did, where keys are acted on */
async function acted(page: Page, key: Sample) {
    if (key === "Control+,") {
        await expect(dialogs(page).getByRole("combobox")).toBeFocused();
        await expect(prompt(page)).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(dialogs(page)).toHaveCount(0);
    } else if (key === "Control+2") {
        await expect.poll(() => split(page)).toBe("2-0");
        await expect(prompt(page)).toHaveCount(0);
        await settled(page);
        await page.keyboard.press("Control+1");
        await expect.poll(() => split(page)).toBe("1");
    } else {
        await expect(prompt(page)).toBeFocused();
        await expect(prompt(page)).toHaveAttribute("placeholder", key === "Control+e" ? "Path" : "Enter command");
        await page.keyboard.press("Escape");
        await expect(prompt(page)).toHaveCount(0);
    }
    await settled(page);
}

for (const [name, open] of [
    ["the file tree", async (page: Page) => focusTree(page)],
    ["the goto bar", async (page: Page) => {
        await page.keyboard.press("Control+e");
        await expect(prompt(page)).toBeFocused();
    }],
    ["the command bar", async (page: Page) => {
        await page.keyboard.press("Control+.");
        await expect(prompt(page)).toBeFocused();
    }]
] as const) {
    test(`a command's key in ${name} is acted on, not left to the browser`, async ({ page }) => {
        await watchKeys(page);
        await openProject(page, "scratch:");
        await gotoFile(page, "/a.txt");
        await settled(page);
        for (const key of SAMPLE) {
            await open(page);
            await pressAndCheck(page, key);
            await acted(page, key);
        }
    });
}

test("in the goto bar the text field keeps the keys that edit it", async ({ page }) => {
    await watchKeys(page);
    await openProject(page, "scratch:");
    await page.keyboard.press("Control+e");
    await prompt(page).pressSequentially("abc def");
    await page.keyboard.press("Control+a");
    await page.keyboard.press("x");
    await expect(prompt(page)).toHaveValue("x");
    await page.keyboard.press("Control+z");
    await expect(prompt(page)).toHaveValue("abc def");
    // A command that changes the text of the document does nothing from here
    await pressAndCheck(page, "Control+d");
    await expect(prompt(page)).toBeFocused();
});

test("a command's key in the project picker is acted on or swallowed", async ({ page }) => {
    await watchKeys(page);
    await openPicker(page);
    await expect(page.locator("#phrase")).toBeFocused();
    for (const key of ["Control+.", "Control+,"] as const) {
        await pressAndCheck(page, key);
        await acted(page, key);
        await expect(page.locator("#phrase")).toBeFocused();
    }
    for (const key of ["Control+e", "Control+2"]) {
        await pressAndCheck(page, key);
        await nothingHappened(page, 0);
    }
});

test("a command's key is swallowed in the dialog of the first visit", async ({ page }) => {
    await watchKeys(page);
    await page.goto("/editor.html");
    await expect(page.locator("#done")).toBeVisible();
    for (const key of SAMPLE) {
        await pressAndCheck(page, key);
        await nothingHappened(page, 1);
    }
});

test("a command's key is swallowed in the preferences, but for the key that closes them", async ({ page }) => {
    await watchKeys(page);
    await openProject(page, "scratch:");
    await page.keyboard.press("Control+,");
    await expect(dialogs(page).getByRole("combobox")).toBeFocused();
    for (const key of ["Control+.", "Control+e", "Control+2", "Control+d"]) {
        await pressAndCheck(page, key);
        await nothingHappened(page, 1);
    }
    await pressAndCheck(page, "Control+,");
    await expect(dialogs(page)).toHaveCount(0);
});

test("a command's key is swallowed while a question waits for an answer", async ({ page }) => {
    await watchKeys(page);
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await settled(page);
    await runCommand(page, "File:Rename");
    await expect(page.locator("#dialog input")).toBeFocused();
    for (const key of SAMPLE) {
        await pressAndCheck(page, key);
        await nothingHappened(page, 0);
        await expect(page.locator("#dialog")).toHaveCount(1);
    }
});

test("a command's key is acted on with the keyboard on the menu bar or on nothing", async ({ page }) => {
    await watchKeys(page);
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await writeUserConfig(page, `{ preferences: { showMenus: true } }`);
    await gotoFile(page, "/a.txt");
    await expect(page.locator("#main-menu")).toBeVisible();
    await settled(page);
    for (const key of SAMPLE) {
        await page.keyboard.press("F10");
        await expect(page.locator("#main-menu > ul > li > a").first()).toBeFocused();
        await pressAndCheck(page, key);
        await acted(page, key);
    }
    for (const key of SAMPLE) {
        await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        await pressAndCheck(page, key);
        await acted(page, key);
    }
});

test("an editor leaves no command's key to the browser either", async ({ page }) => {
    await watchKeys(page);
    await openProject(page, "scratch:");
    // The start page is read-only: ACE does not run what would change it
    for (const key of ["Control+d", "Control+/", "Control+u"]) {
        await pressAndCheck(page, key);
    }
});

/*
 * A text field keeps the keys that edit and move in it: in the goto bar, and in
 * the dialogs of lib/modal.ts, which are in a shadow tree.
 */
const FIELDS = [
    ["the field for a GitHub repository", async (page: Page) => {
        await openPicker(page);
        await pickerEntry(page, "GitHub Repository").click();
        const field = dialog(page).getByLabel("Repository");
        await expect(field).toBeFocused();
        return field;
    }],
    ["the filter of the preferences", async (page: Page) => {
        await openProject(page, "scratch:");
        await page.keyboard.press(await page.evaluate(() => /mac/i.test(navigator.platform)) ? "Meta+," : "Control+,");
        const field = dialogs(page).getByRole("combobox");
        await expect(field).toBeFocused();
        return field;
    }],
    ["the goto bar", async (page: Page) => {
        await openProject(page, "scratch:");
        await page.keyboard.press(await page.evaluate(() => /mac/i.test(navigator.platform)) ? "Meta+e" : "Control+e");
        await expect(prompt(page)).toBeFocused();
        return prompt(page);
    }]
] as const;

for (const [name, open] of FIELDS) {
    test(`${name} is edited with the keys of a text field`, async ({ page }) => {
        await watchKeys(page);
        const field = await open(page);
        const selection = () => field.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]);
        /** The key is the field's own, and this is what it does there */
        const press = async (key: string, value: string, start: number, end = start) => {
            expect(await prevented(page, key), `${key} kept from the browser`).toBe(false);
            await expect(field, key).toHaveValue(value);
            expect(await selection(), key).toEqual([start, end]);
        };
        const all = "alpha beta gamma";
        await field.pressSequentially(all);
        await press("Control+ArrowLeft", all, 11);
        await press("Control+ArrowLeft", all, 6);
        await press("Control+ArrowRight", all, 10);
        await press("Control+Shift+ArrowLeft", all, 6, 10);
        await press("Control+Shift+ArrowRight", all, 10);
        await press("Control+Home", all, 0);
        await press("Control+Shift+End", all, 0, 16);
        await press("Control+End", all, 16);
        await press("Control+Shift+Home", all, 0, 16);
        await press("Control+End", all, 16);
        await press("Control+a", all, 0, 16);
        await page.keyboard.type("x");
        await expect(field).toHaveValue("x");
        // Undo and redo give back what was there, by either key for redo
        for (const redo of ["Control+Shift+z", "Control+y"]) {
            expect(await prevented(page, "Control+z")).toBe(false);
            await expect(field).toHaveValue(all);
            expect(await prevented(page, redo), `${redo} kept from the browser`).toBe(false);
            await expect(field).toHaveValue("x");
        }
        await field.fill(all);
        await press("Control+Backspace", "alpha beta ", 11);
        await press("Control+Home", "alpha beta ", 0);
        await press("Control+Delete", " beta ", 0);
        // These do nothing in a field of one line, and are the field's all the same
        for (const key of ["Control+ArrowUp", "Control+ArrowDown", "Control+Shift+ArrowUp", "Control+Shift+ArrowDown"]) {
            expect(await prevented(page, key), `${key} kept from the browser`).toBe(false);
        }
        // A command's key is still not the browser's
        for (const key of ["Control+d", "Control+j", "Alt+ArrowLeft"]) {
            if (name === "the goto bar" && key === "Control+j") {
                continue; // There the command runs, and the bar changes
            }
            await pressAndCheck(page, key);
        }
        await expect(field).toBeFocused();
        await expect(field).toHaveValue(" beta ");
    });

    test(`on a Mac the keys of a text field are left to ${name}`, async ({ page }) => {
        await page.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }));
        await watchKeys(page);
        const field = await open(page);
        await field.pressSequentially("alpha beta");
        // Only whether the browser gets them: what it does with them is up to a Mac
        const keys = ["Meta+a", "Meta+z", "Meta+Shift+z",
            ...["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].flatMap((key) => [`Meta+${key}`, `Meta+Shift+${key}`]),
            "Alt+ArrowLeft", "Alt+Shift+ArrowLeft", "Alt+ArrowRight", "Alt+Shift+ArrowRight", "Alt+ArrowUp", "Alt+ArrowDown",
            "Meta+Backspace", "Alt+Backspace", "Alt+Delete"];
        const kept: string[] = [];
        for (const key of keys) {
            if (await prevented(page, key)) {
                kept.push(key);
            }
        }
        expect(kept, "kept from the browser").toEqual([]);
        // With Control a Mac's key is not one of these
        await pressAndCheck(page, "Control+d");
    });
}

test("in a dialog a key that edits a text field is swallowed where there is no text field", async ({ page }) => {
    await watchKeys(page);
    await openPicker(page);
    await pickerEntry(page, "GitHub Repository").click();
    await expect(dialog(page).getByLabel("Repository")).toBeFocused();
    const box = dialog(page).getByLabel("Open read only");
    const cancel = dialog(page).getByRole("button", { name: "Cancel" });
    for (const control of [box, cancel]) {
        await control.focus();
        for (const key of ["Control+a", "Control+z", "Control+ArrowLeft"]) {
            await pressAndCheck(page, key);
        }
    }
    await expect(dialogs(page)).toHaveCount(1);
});

test("in an editor the keys that edit a text field run the editor's commands", async ({ page }) => {
    await watchKeys(page);
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await settled(page);
    const all = "alpha beta gamma";
    await page.keyboard.type(all);
    const selected = () => page.evaluate(() => window.zed!.getService("editor").getActiveEditor().getSelectedText());
    const column = () => page.evaluate(() => window.zed!.getService("editor").getActiveEditor().getCursorPosition().column);
    const text = async () => (await activeSession(page)).value;
    await pressAndCheck(page, "Control+ArrowLeft");
    expect(await column()).toBe(11);
    await pressAndCheck(page, "Control+Shift+ArrowLeft");
    expect(await selected()).toBe(" ");
    await pressAndCheck(page, "Control+Home");
    expect(await column()).toBe(0);
    await pressAndCheck(page, "Control+Shift+End");
    expect(await selected()).toBe(all);
    await pressAndCheck(page, "Control+End");
    await pressAndCheck(page, "Control+a");
    expect(await selected()).toBe(all);
    await page.keyboard.type("x");
    expect(await text()).toBe("x");
    await pressAndCheck(page, "Control+z");
    expect(await text()).toBe(all);
    await pressAndCheck(page, "Control+y");
    expect(await text()).toBe("x");
    await pressAndCheck(page, "Control+Backspace");
    expect(await text()).toBe("");
});
