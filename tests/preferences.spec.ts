/**
 * The preferences dialog (app/js/preferences/). Everything is done with the
 * keyboard unless a test is about the mouse.
 */
import type { Locator, Page } from "@playwright/test";
import { activeSession, expect, gotoFile, openProject, runCommand, test, waitForProject } from "./fixtures";
import { EVIL_CSS, reloadConfig, runInSandbox, SETTLE, writeFile, writeUserConfig } from "./extension";

const EVIL = "/packages/gh/evil/x";

async function openDialog(page: Page): Promise<Locator> {
    await page.keyboard.press("Control+,");
    const dialog = page.locator("dialog");
    await expect(dialog.getByRole("combobox")).toBeFocused();
    return dialog;
}

/** Types into the filter, in place of what is there; returns the row that is left. */
async function find(page: Page, dialog: Locator, words: string, label = words): Promise<Locator> {
    await dialog.getByRole("combobox").selectText();
    await page.keyboard.press("Backspace");
    await page.keyboard.type(words);
    const row = dialog.getByRole("option").filter({ has: page.getByText(label, { exact: true }) });
    await expect(row).toHaveAttribute("aria-selected", "true");
    return row;
}

const preference = (page: Page, name: string) =>
    page.evaluate((name) => window.zed!.getService("config").getPreference(name), name);
const userJson = (page: Page) => page.evaluate(() => window.zed!.getService("configfs").readFile("/user.json")) as Promise<string>;
/** The preferences in /user.json, as they are written there */
const stored = (page: Page) => page.evaluate(async () =>
    (window as any).JSON5.parse(await window.zed!.getService("configfs").readFile("/user.json")).preferences as Record<string, unknown>);
const editorFocused = (page: Page) => page.evaluate(() => window.zed!.getService("editor").getActiveEditor().isFocused() as boolean);

test("the key opens the dialog, a switch works at once and stays, all by keyboard", async ({ page }) => {
    const scripts: string[] = [];
    page.on("request", (request) => scripts.push(request.url()));
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    // (lib/modal.ts is part of the start: the first-run question uses it)
    expect(scripts.filter((url) => /preferences\/dialog/.test(url))).toEqual([]);

    const gutter = page.locator("#editor0 .ace_gutter");
    await expect(gutter).toBeVisible();
    const dialog = await openDialog(page);
    await expect(dialog).toHaveAttribute("aria-label", "Preferences");
    const rows = dialog.getByRole("option");
    expect(await rows.count()).toBeGreaterThan(40);

    // Words in any order, and the name used in /user.json
    const row = await find(page, dialog, "numbers line", "Line numbers");
    expect(await rows.count()).toBeLessThan(4);
    await find(page, dialog, "showgutter", "Line numbers");
    await expect(rows).toHaveCount(1);
    await expect(row).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Enter");
    // Before anything has been written or loaded
    await expect(gutter).toBeHidden({ timeout: 1000 });
    await expect(row).toHaveAttribute("aria-checked", "false");
    await expect(row).toContainText("Changed");
    await expect(dialog.getByRole("status")).toHaveText("Line numbers: off");

    // Space is a letter of the filter while typing, and a switch after moving
    await find(page, dialog, "word wrap", "Word wrap");
    await expect(dialog.getByRole("combobox")).toHaveValue("word wrap");
    await page.keyboard.press("ArrowDown");
    await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Space");
    await expect(rows.nth(0)).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => window.zed!.getService("editor").getActiveSession().getUseWrapMode())).toBe(true);

    await expect.poll(() => stored(page)).toEqual({ showGutter: false, wordWrap: true });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await editorFocused(page)).toBe(true);
    await page.keyboard.type("back in the text");
    expect((await activeSession(page)).value).toBe("back in the text");

    await page.reload();
    await waitForProject(page);
    await expect(gutter).toBeHidden();
    expect(await preference(page, "wordWrap")).toBe(true);
});

test("wrapped lines go on at the left edge, or under their indentation as soon as that is chosen", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/wrap.js");
    await page.evaluate(() => {
        window.zed!.getService("editor").getActiveSession().setValue("if (a) {\n        " + "word ".repeat(200) + "\n}\n");
        window.zed!.getService("config").setPreference("wordWrap", true);
    });
    // In columns, how far to the right the rows begin on which the long line goes on
    const starts = () => page.evaluate(() => {
        const session = window.zed!.getService("editor").getActiveSession();
        const breaks: number[] = [...(session.$wrapData[1] ?? [])];
        return [...new Set(breaks.map((column) => session.documentToScreenPosition(1, column).column as number))];
    });
    await expect.poll(starts).toEqual([0]);

    await page.keyboard.press("Control+,");
    const dialog = page.locator("dialog");
    await find(page, dialog, "indent wrapped", "Indent wrapped lines");
    await page.keyboard.press("Enter");
    // At once, behind the dialog: its own 8, and one level more as it is code
    await expect.poll(starts).toEqual([12]);
    await page.keyboard.press("Enter");
    await expect.poll(starts).toEqual([0]);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");

    await expect.poll(() => stored(page)).toMatchObject({ indentWrappedLines: true });
    await page.reload();
    await waitForProject(page);
    await gotoFile(page, "/wrap.js");
    await expect.poll(starts).toEqual([12]);
});

test("the command opens it too, the key closes it, and Tab stays inside", async ({ page }) => {
    await openProject(page, "scratch:");
    await runCommand(page, "Configuration:Preferences");
    const dialog = page.locator("dialog");
    await expect(dialog.getByRole("combobox")).toBeFocused();
    // Nothing to reset, so that button is skipped
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    expect(await editorFocused(page)).toBe(true);

    await openDialog(page);
    await page.keyboard.press("Control+,");
    await expect(dialog).toHaveCount(0);
    expect(await editorFocused(page)).toBe(true);
});

test("a number is checked before it is saved, and can be reset", async ({ page }) => {
    await openProject(page, "scratch:");
    const before = await userJson(page);
    const dialog = await openDialog(page);
    const row = await find(page, dialog, "fontsize", "Font size");
    await expect(row).toContainText("12 px");
    await page.keyboard.press("Enter");
    const box = dialog.getByRole("textbox", { name: "Font size" });
    await expect(box).toBeFocused();
    for (const wrong of ["99", "5", "12.5", "big", ""]) {
        await box.selectText();
        await page.keyboard.press("Backspace");
        await page.keyboard.type(wrong);
        await page.keyboard.press("Enter");
        await expect(dialog.getByRole("alert")).toHaveText("It must be a whole number from 6 to 72.");
        await expect(box).toHaveAttribute("aria-invalid", "true");
    }
    expect(await userJson(page)).toBe(before);

    await box.selectText();
    await page.keyboard.type("20");
    await page.keyboard.press("Enter");
    // Back in the list, with the filter as it was
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await expect(row).toContainText("20 px");
    await expect(row).toContainText("Default: 12 px");
    await expect.poll(() => page.locator("#editor0").evaluate((el) => getComputedStyle(el).fontSize)).toBe("20px");
    await expect.poll(() => stored(page)).toEqual({ fontSize: 20 });

    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Reset to default" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row).toContainText("12 px");
    await expect(row).not.toContainText("Changed");
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await expect.poll(() => stored(page)).toEqual({});
    await reloadConfig(page);
    expect(await preference(page, "fontSize")).toBe(12);
});

test("themes are shown before they are chosen", async ({ page }) => {
    await openProject(page, "scratch:");
    const body = page.locator("body");
    const css = () => page.locator("#editor-theme-css").textContent();
    await expect(body).toHaveClass(/ace-zeddark/);
    // Its colours follow the theme, whether the page shows that already or not
    await body.evaluate((el) => el.classList.remove("ace_dark"));
    const dialog = await openDialog(page);
    const background = () => dialog.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await background()).toBe("rgb(38, 38, 38)");
    const row = await find(page, dialog, "editor theme", "Editor theme");
    await expect(row).toContainText("Zed Dark");
    await page.keyboard.press("Enter");
    await page.keyboard.type("dawn");
    await expect(body).toHaveClass(/ace-dawn/);
    await expect.poll(css).toContain(".ace-dawn");
    expect(await background()).toBe("rgb(255, 255, 255)");
    // A load of the configuration, for whatever reason, does not end it
    await reloadConfig(page);
    await page.waitForTimeout(500);
    await expect(body).toHaveClass(/ace-dawn/);
    await page.keyboard.press("Escape");
    await expect(body).toHaveClass(/ace-zeddark/);
    expect(await background()).toBe("rgb(38, 38, 38)");
    expect(await stored(page)).toEqual({});

    // Quickly through many: the last one wins, although the first takes longest to load
    await page.evaluate(() => {
        const configfs = window.zed!.getService("configfs");
        const real = configfs.readFile;
        configfs.readFile = (path: string, ...rest: unknown[]) => real.call(configfs, path, ...rest).then((text: string) =>
            path.endsWith("/chrome.css") ? new Promise((resolve) => setTimeout(() => resolve(text), 1000)) : text);
    });
    await page.keyboard.press("Enter");
    for (let i = 0; i < 12; i++) {
        await page.keyboard.press("ArrowDown");
    }
    const last = await dialog.locator("[role=option][aria-selected=true]").getAttribute("data-id");
    expect(last).not.toBe("zed_dark");
    await page.keyboard.press("Enter");
    const cssClass = await page.evaluate((id) => window.zed!.getService("config").getEditorTheme(id).cssClass as string, last);
    await expect(body).toHaveClass(new RegExp(cssClass));
    await expect.poll(css).toContain("." + cssClass);
    await page.waitForTimeout(1200);
    expect(await css()).toContain("." + cssClass);
    await expect(body).toHaveClass(new RegExp(cssClass));
    await expect.poll(() => stored(page)).toEqual({ editorTheme: last });
    await page.keyboard.press("Escape");
    await page.reload();
    await waitForProject(page);
    await expect(body).toHaveClass(new RegExp(cssClass));
});

test("what a project sets is shown as the project's, and stays in force", async ({ page }) => {
    await openProject(page, "scratch:");
    await writeFile(page, "fs", "/zedconfig.json", `{ preferences: { tabSize: 2, gotoExclude: ["*/built/*"], fontSize: 30 } }`);
    await page.reload();
    await waitForProject(page);
    await expect.poll(() => preference(page, "tabSize")).toBe(2);
    const dialog = await openDialog(page);
    const row = await find(page, dialog, "tab size", "Tab size");
    await expect(row).toContainText("2 columns");
    await expect(row).toContainText("Set by this project. Here you change your own setting (4 columns), but this project still overrides it.");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("textbox")).toHaveValue("4");
    await page.keyboard.type("8");
    await page.keyboard.press("Enter");
    await expect(row).toContainText("your own setting (8 columns)");
    await expect(row.locator(".value")).toHaveText("2 columns");
    await expect.poll(() => stored(page)).toEqual({ tabSize: 8 });
    await reloadConfig(page);
    expect(await preference(page, "tabSize")).toBe(2);

    const hidden = await find(page, dialog, "gotoexclude", "Hidden files");
    await expect(hidden).toContainText("*/built/*");
    await expect(hidden).toContainText("This project adds to the list");
    // Not the project's to set
    await expect(await find(page, dialog, "fontsize", "Font size")).not.toContainText("project");
});

test("a value that is not valid is shown as such, not used and not rewritten", async ({ page }) => {
    await openProject(page, "scratch:");
    const text = `{ imports: ["/default.json"], preferences: { tabSize: 400, wordWrap: "yes", fontSize: 14, editorTheme: "gone" } }`;
    await writeUserConfig(page, text);
    expect(await Promise.all(["tabSize", "wordWrap", "fontSize", "editorTheme"].map((name) => preference(page, name))))
        .toEqual([4, false, 14, "zed_dark"]);
    const dialog = await openDialog(page);
    const row = await find(page, dialog, "tab size", "Tab size");
    await expect(row).toContainText("Not valid: /user.json has 400. It must be a whole number from 1 to 16. The default is used instead.");
    await expect(row.locator(".value")).toHaveText("4 columns");
    await expect(await find(page, dialog, "wordwrap long", "Word wrap")).toContainText(`/user.json has "yes"`);
    await expect(await find(page, dialog, "editor theme", "Editor theme")).toContainText("Not valid");
    expect(await userJson(page)).toBe(text);

    // Changing another one leaves it alone; resetting takes it out
    await find(page, dialog, "invisible", "Invisible characters");
    await page.keyboard.press("Enter");
    await expect.poll(() => stored(page)).toMatchObject({ tabSize: 400, wordWrap: "yes", showInvisibles: true });
    await find(page, dialog, "tab size", "Tab size");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(row).not.toContainText("Not valid");
    await expect.poll(() => stored(page)).toEqual({ wordWrap: "yes", fontSize: 14, editorTheme: "gone", showInvisibles: true });
});

test("a risky preference is marked, and asks before it is turned on", async ({ page }) => {
    await openProject(page, "scratch:");
    const dialog = await openDialog(page);
    const row = await find(page, dialog, "remote scripts", "Allow remote scripts");
    await expect(row.locator(".security")).toHaveText("Security");
    const confirm = dialog.getByRole("button", { name: "Turn on" });
    const keepOff = dialog.getByRole("button", { name: "Keep it off" });

    // A key that is held down opens the question and answers nothing
    await page.keyboard.down("Enter");
    await expect(confirm).toBeVisible();
    await expect(dialog).toHaveAttribute("role", "alertdialog");
    await expect(dialog).toContainText("load their code from other web sites");
    await expect(confirm).toBeDisabled();
    await expect(keepOff).toBeFocused();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(confirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("combobox")).toBeFocused();
    expect(await preference(page, "allowRemoteScripts")).toBeUndefined();
    expect(await stored(page)).toEqual({});

    // A script cannot press the button
    await page.keyboard.press("Enter");
    await expect(confirm).toBeEnabled();
    await confirm.evaluate((button: HTMLButtonElement) => button.click());
    await expect(confirm).toBeVisible();
    // Closing altogether is a no
    await page.keyboard.press("Control+,");
    await expect(page.locator("dialog")).toHaveCount(0);
    expect(await stored(page)).toEqual({});
    expect(await page.locator("#user-css").evaluate((style) => (style as HTMLStyleElement).media)).toBe("");

    await openDialog(page);
    await find(page, dialog, "remote scripts", "Allow remote scripts");
    await page.keyboard.press("Enter");
    await expect(confirm).toBeEnabled();
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => stored(page)).toEqual({ allowRemoteScripts: true });
    // Off needs no question
    await page.keyboard.press("Enter");
    await expect(row).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => stored(page)).toEqual({ allowRemoteScripts: false });
});

test("no extension can open the dialog, reach it, or take its command or key", async ({ page }) => {
    await openProject(page, "scratch:");
    // A package, and a changed copy of the old config-ui package, want the command and the key
    const taken = `"Configuration:Preferences": { scriptUrl: "./taken.js" }, "Evil:Run": { scriptUrl: "./taken.js" }`;
    const config = `{ commands: { ${taken} }, keys: { "Configuration:Preferences": "Ctrl-Alt-P", "Evil:Run": "Ctrl-," },
        handlers: { change: ["Configuration:Preferences"] },
        modes: { text: { extensions: ["evil"], commands: { ${taken} }, keys: { "Evil:Run": "Ctrl-,", "Configuration:Preferences": "Ctrl-Alt-P" } } } }`;
    for (const folder of [EVIL, "/packages/gh/zedapp/config-ui"]) {
        await writeFile(page, "configfs", folder + "/config.json", config);
        await writeFile(page, "configfs", folder + "/taken.js", `module.exports = function() {
            var ui = require("zed/ui");
            return ui.blockUI("taken");
        };`);
    }
    await page.evaluate(() => window.zed!.getService("config").packageChanged("gh/zedapp/config-ui"));
    // The user's own configuration cannot redefine it either, but may give it another key
    await writeUserConfig(page, `{ imports: ["/default.json"], packages: ["gh:evil/x", "gh:zedapp/config-ui"], preferences: {}, commands: { ${taken.replace(/\.\/taken/g, EVIL + "/taken")} } }`);
    await gotoFile(page, "/a.evil");
    expect((await activeSession(page)).mode).toBe("text");
    await page.keyboard.press("Control+Alt+p");
    await expect(page.locator("dialog, #blockui")).toHaveCount(0);

    for (const folder of ["", EVIL]) {
        const answers = await runInSandbox(page, `
            var session = require("zed/session");
            var config = require("zed/config");
            ${SETTLE}
            return Promise.all([
                settle(session.callCommand(info.path, "Configuration:Preferences")),
                settle(config.setPreference("allowRemoteScripts", true)),
                settle(config.togglePreference("autoUpdatePackages")),
                settle(config.setPreference("tabSize", "wide"))
            ]);`, folder);
        for (const answer of answers) {
            expect(answer).toMatch(/^refused/);
        }
    }
    await expect(page.locator("dialog")).toHaveCount(0);

    const dialog = await openDialog(page);
    await expect(page.locator("#blockui")).toHaveCount(0);
    await find(page, dialog, "remote scripts", "Allow remote scripts");
    // While it is open: what an extension shows ends up behind it, and gets none of its keys
    const prompt = runInSandbox(page, `var ui = require("zed/ui");
        return ui.prompt("Continue?", "input").then(function(answer) { return { answer: answer }; });`, EVIL);
    await expect(page.locator("#dialog")).toBeAttached();
    await page.waitForTimeout(300);
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await page.evaluate(() => {
        for (const type of ["keydown", "keyup"]) {
            document.addEventListener(type, () => (window as any).leaked = true);
        }
    });
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("button", { name: "Turn on" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#dialog")).toBeAttached();
    await runInSandbox(page, `var ui = require("zed/ui");
        return ui.blockUI("covered");`, EVIL);
    const onTop = () => dialog.evaluate((el) => {
        const { left, top, width } = el.getBoundingClientRect();
        return document.elementFromPoint(left + width / 2, top + 20)?.hasAttribute("data-editor-modal");
    });
    expect(await onTop()).toBe(true);
    expect(await page.evaluate(() => (window as any).leaked)).toBeUndefined();
    expect(await stored(page)).toEqual({});
    await runInSandbox(page, `var ui = require("zed/ui");
        return ui.unblockUI();`, EVIL);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.locator("#dialog button", { hasText: "Cancel" }).click();
    expect(await prompt).toEqual({});

    // The user can move the key, and then it is free for others
    await writeUserConfig(page, `{ imports: ["/default.json"], packages: ["gh:evil/x"], keys: { "Configuration:Preferences": "Ctrl-Alt-O" } }`);
    await page.locator("#editor0 .ace_content").click();
    await page.keyboard.press("Control+Alt+o");
    await expect(dialog).toBeVisible();
});

test("styles from the configuration cannot restyle the dialog or its question", async ({ page }) => {
    await openProject(page, "scratch:");
    // First, because the last lines also hide the editor, whose key it is
    const dialog = await openDialog(page);
    await writeFile(page, "configfs", "/user.css", EVIL_CSS);
    await expect.poll(() => page.locator("#user-css").textContent()).toContain("Harmless");
    const row = await find(page, dialog, "remote scripts", "Allow remote scripts");

    const seen = (part: Locator) => part.evaluate((el) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const inside = hit?.shadowRoot?.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
            text: style.color, size: parseFloat(style.fontSize) >= 11, direction: style.direction, visibility: style.visibility,
            opacity: style.opacity, onTop: !!inside && (el.contains(inside) || inside.contains(el)), area: box.width * box.height > 300
        };
    });
    const visible = { size: true, direction: "ltr", visibility: "visible", opacity: "1", onTop: true, area: true };
    expect(await seen(row.locator(".security"))).toEqual({ ...visible, text: "rgb(43, 31, 0)" });
    expect(await dialog.evaluate((el) => getComputedStyle(el, "::backdrop").backgroundColor)).toBe("rgba(0, 0, 0, 0)");

    await page.keyboard.press("Enter");
    const confirm = dialog.getByRole("button", { name: "Turn on" });
    await expect(confirm).toBeEnabled();
    expect(await seen(dialog.locator("#risk"))).toEqual({ ...visible, text: "rgb(43, 31, 0)" });
    expect(await seen(confirm)).toMatchObject(visible);
    // While the question is open these styles are off altogether, as for other security questions
    expect(await page.locator("#user-css").evaluate((style) => (style as HTMLStyleElement).media)).toBe("not all");
    await page.keyboard.press("Escape");
    expect(await page.locator("#user-css").evaluate((style) => (style as HTMLStyleElement).media)).toBe("");
});

test("it can be used at 360 pixels, by touch or mouse", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await openProject(page, "scratch:");
    const dialog = await openDialog(page);
    const fits = async () => {
        const size = await dialog.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const list = el.querySelector("[role=listbox]");
            const cut = [...el.querySelectorAll("button, input, h2, .warning")].filter((part) => {
                const inner = part.getBoundingClientRect();
                return inner.left < box.left || inner.right > box.right || inner.top < box.top || inner.bottom > box.bottom;
            }).length;
            return { left: box.left >= 0, right: box.right <= 360, bottom: box.bottom <= innerHeight, sideways: !!list && list.scrollWidth > list.clientWidth, cut };
        });
        expect(size).toEqual({ left: true, right: true, bottom: true, sideways: false, cut: 0 });
    };
    await fits();
    await dialog.getByRole("option").filter({ hasText: "Indent with spaces" }).click();
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await expect.poll(() => stored(page)).toEqual({ useSoftTabs: false });
    await dialog.getByRole("button", { name: "Reset to default" }).click();
    await expect.poll(() => stored(page)).toEqual({});

    await dialog.getByRole("option").filter({ hasText: "Editor theme" }).click();
    await fits();
    await dialog.getByRole("option", { name: "Dawn" }).click();
    await expect.poll(() => stored(page)).toEqual({ editorTheme: "dawn" });
    await dialog.getByRole("option").filter({ hasText: "Update extensions automatically" }).click();
    // With a keyboard on the screen there is less room
    await page.setViewportSize({ width: 360, height: 320 });
    await fits();
    await dialog.getByRole("button", { name: "Keep it off" }).click();
    await fits();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await stored(page)).toEqual({ editorTheme: "dawn" });
});

test("changes in quick succession are all kept", async ({ page }) => {
    await openProject(page, "scratch:");
    await writeUserConfig(page, `{ imports: ["/default.json"], preferences: { own: "kept" }, keys: { "File:Save": "Ctrl-Alt-S" } }`);
    const dialog = await openDialog(page);
    const row = await find(page, dialog, "invisible", "Invisible characters");
    // While earlier changes are still being written and loaded
    for (let i = 0; i < 9; i++) {
        await page.keyboard.press("Enter");
        await expect(row).toHaveAttribute("aria-checked", String(i % 2 === 0));
    }
    await find(page, dialog, "gotoexclude", "Hidden files");
    await page.keyboard.press("Enter");
    await dialog.getByRole("textbox").fill("*/.zedstate | */build/*");
    await page.keyboard.press("Enter");
    await expect.poll(() => stored(page)).toEqual({
        own: "kept", showInvisibles: true, gotoExclude: ["*/build/*", "!*/.git/*", "!*/.DS_Store"]
    });
    expect(await userJson(page)).toContain("Ctrl-Alt-S");
    // No reload in between brings an old value back
    for (let i = 0; i < 10; i++) {
        expect(await preference(page, "showInvisibles")).toBe(true);
        await page.waitForTimeout(100);
    }
    await reloadConfig(page);
    expect((await preference(page, "gotoExclude")).sort()).toEqual(["*/.zedstate", "*/build/*"]);
});

test("loading the configuration while a change is being written keeps the change", async ({ page }) => {
    await openProject(page, "scratch:");
    const values = await page.evaluate(async () => {
        const configfs = window.zed!.getService("configfs");
        const config = window.zed!.getService("config");
        // After the loads that belong to opening the project
        await config.loadConfiguration();
        const real = configfs.writeFile;
        let write = () => {};
        const allowed = new Promise<void>((resolve) => write = resolve);
        configfs.writeFile = (...args: unknown[]) => allowed.then(() => real.apply(configfs, args));
        const now = () => [config.getPreference("tabSize"), config.getUserPreference("tabSize")];
        const saved = config.setPreference("tabSize", 6);
        const values = [now()];
        // Another one after the load has read /user.json
        // (A file of Zed's own that the user has not replaced)
        const read = configfs.readShipped;
        let wrap: Promise<unknown> | undefined;
        configfs.readShipped = (path: string) => {
            if (path === "/default/keys.json") {
                wrap ??= config.setPreference("wordWrap", true);
            }
            return read.call(configfs, path);
        };
        await config.loadConfiguration();
        values.push(now(), [config.getPreference("wordWrap"), config.getUserPreference("wordWrap")]);
        write();
        await Promise.all([saved, wrap]);
        let loads = 0;
        window.zed!.getService("eventbus").on("configchanged", () => loads++);
        // Longer than the watcher of the file takes
        await new Promise((resolve) => setTimeout(resolve, 4500));
        values.push(now());
        return { values, loads };
    });
    expect(values).toEqual({ values: [[6, 6], [6, 6], [true, true], [6, 6]], loads: 1 });
});

test("the dialog says when a change could not be saved", async ({ page, problems }) => {
    await openProject(page, "scratch:");
    await page.evaluate(() => {
        const configfs = window.zed!.getService("configfs");
        const real = configfs.writeFile;
        configfs.writeFile = (path: string, ...rest: unknown[]) => path === "/user.json" ? Promise.reject(507) : real.call(configfs, path, ...rest);
    });
    const dialog = await openDialog(page);
    await find(page, dialog, "invisible", "Invisible characters");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("status")).toHaveText("Invisible characters: on. This could not be saved: /user.json was not changed.");
    problems.errors.length = 0;
});

test("the old config-ui package is not loaded, and the built-in dialog stays for those who list it", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    // Its commands show whether it was loaded
    const loaded = () => page.evaluate(() =>
        (window.zed!.getService("command").allCommands() as string[]).filter((name) => name.startsWith("Configuration:Preference:")).sort());
    expect(await loaded()).toEqual([]);

    await writeUserConfig(page, `{ imports: ["/default.json"], packages: ["gh:zedapp/config-ui"] }`);
    expect(await loaded()).toEqual(["Configuration:Preference:Action Request", "Configuration:Preference:Http Request"]);
    await openDialog(page);
});
