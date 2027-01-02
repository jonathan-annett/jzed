/**
 * The goto and command bar is a drop-down: it closes when the user turns to
 * something else, and there is never a second one. Likewise the menus of the
 * menu bar.
 *
 * Enter runs the entry for the text that is in the bar when it is pressed, and
 * a click the entry that was under the pointer when the button went down.
 */
import type { Page } from "@playwright/test";
import { test, expect, openProject, gotoFile, activeSession, runCommand } from "./fixtures";
import { writeUserConfig } from "./extension";

const box = (page: Page) => page.locator("#goto");
const input = (page: Page) => page.locator("#gotoinput");
const tree = (page: Page) => page.locator("#file-tree");
const inEditor = (page: Page) => page.evaluate(() => !!document.activeElement?.closest(".ace_editor"));
/** ACE takes the keyboard once more a moment after `focus()` */
const settled = (page: Page) => page.waitForTimeout(100);

/** The traditional layout: menu bar and file tree always there */
async function traditional(page: Page) {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        await fs.writeFile("/a.txt", "a");
        await fs.writeFile("/b.txt", "b");
    });
    await runCommand(page, "Navigate:Reload Filelist");
    await settled(page);
    await gotoFile(page, "/a.txt");
    await writeUserConfig(page, `{ preferences: { showMenus: true, persistentTree: true } }`);
    await expect(page.locator("#main-menu")).toBeVisible();
    await expect(tree(page).getByText("a.txt")).toBeVisible();
    await page.locator("#editor0 .ace_content").click();
    await settled(page);
}

/** A point of the tree with no entry at it */
async function clickTree(page: Page) {
    const area = (await tree(page).boundingBox())!;
    await page.mouse.click(area.x + area.width / 2, area.y + area.height - 20);
}

async function openBox(page: Page, key: string) {
    await page.keyboard.press(key);
    await expect(input(page)).toBeFocused();
    await expect(box(page)).toHaveCount(1);
}

for (const [name, key] of [["command bar", "Control+."], ["goto bar", "Control+e"]] as const) {
    test(`a click on the file tree closes the ${name}, and the next one is alone`, async ({ page }) => {
        await traditional(page);
        await openBox(page, key);
        await clickTree(page);
        // Soft, so that the next press is tried in any case
        await expect.soft(box(page)).toHaveCount(0);
        // The keyboard is where the click put it, and stays there
        await settled(page);
        expect(await inEditor(page)).toBe(false);
        await openBox(page, key);
        await input(page).pressSequentially("a");
        await page.keyboard.press("Escape");
        await expect(box(page)).toHaveCount(0);
    });
}

test("a click on an entry of the tree closes the bar and opens the file", async ({ page }) => {
    await traditional(page);
    await gotoFile(page, "/b.txt");
    await settled(page);
    await openBox(page, "Control+.");
    await tree(page).getByText("a.txt").click();
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe("/a.txt");
});

test("a click on the menu bar, the path bar or another split closes the bar", async ({ page }) => {
    await traditional(page);
    const file = page.locator("#main-menu > ul > li > a", { hasText: "File" });
    await openBox(page, "Control+.");
    // Held down for a moment, as a hand does
    await file.click({ delay: 150 });
    await expect(box(page)).toHaveCount(0);
    await settled(page);
    // The menu that was clicked is open, with the keyboard
    await expect(page.locator("#main-menu li.open")).toHaveCount(1);
    await expect(file).toBeFocused();
    await page.keyboard.press("Escape");
    await expect.poll(() => inEditor(page)).toBe(true);
    await settled(page);

    // A place that cannot take the keyboard: the editor has it again
    await openBox(page, "Control+.");
    const menubar = (await page.locator("#main-menu").boundingBox())!;
    await page.mouse.click(menubar.x + menubar.width - 10, menubar.y + menubar.height / 2);
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => inEditor(page)).toBe(true);
    await settled(page);

    await page.keyboard.press("Control+2");
    await expect.poll(() => page.evaluate(() => window.zed!.getService("state").get("split"))).toBe("2-0");
    await settled(page);
    await openBox(page, "Control+.");
    // Beneath the bar, which lies over its own split
    const other = (await page.locator("#editor0").boundingBox())!;
    await page.mouse.click(other.x + other.width / 2, other.y + other.height - 20);
    await expect(box(page)).toHaveCount(0);
    await settled(page);
    await openBox(page, "Control+.");
});

test("a click in the preview pane or on its edge closes the bar", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/readme.md");
    await page.keyboard.insertText("# Title");
    await runCommand(page, "Split:Preview");
    await expect(page.frameLocator("#preview").getByRole("heading")).toBeVisible();
    await settled(page);
    const pane = (await page.locator("#preview").boundingBox())!;
    for (const x of [pane.x + pane.width / 2, pane.x - 0.5]) {
        await page.locator("#editor0 .ace_content").click();
        await settled(page);
        await openBox(page, "Control+.");
        await page.mouse.click(x, pane.y + pane.height / 2);
        await expect(box(page)).toHaveCount(0);
    }
});

test("a click in the editor closes the goto bar and leaves the cursor where it was put", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await page.keyboard.insertText("one\ntwo\nthree\nfour\nfive\nsix");
    await settled(page);
    await openBox(page, "Control+e");
    // Below the bar
    const last = page.locator("#editor0 .ace_line", { hasText: "six" });
    const line = (await last.boundingBox())!;
    const editorArea = (await page.locator("#editor0").boundingBox())!;
    // Past the end of the last line, clear of the list
    await page.mouse.click(editorArea.x + 45, line.y + line.height / 2);
    await expect(box(page)).toHaveCount(0);
    await settled(page);
    expect(await page.evaluate(() =>
        window.zed!.getService("editor").getActiveEditor().getCursorPosition().row)).toBe(5);
});

test("the bar's own key leaves it as it is; another command's key changes it", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await settled(page);
    for (const [key, other, placeholder] of [
        ["Control+.", "Control+e", "Path"], ["Control+e", "Control+.", "Enter command"]
    ] as const) {
        await openBox(page, key);
        await input(page).pressSequentially("typed");
        await page.keyboard.press(key);
        await settled(page);
        await expect(box(page)).toHaveCount(1);
        await expect(input(page)).toBeFocused();
        await expect(input(page)).toHaveValue("typed");
        await page.keyboard.press(other);
        await expect(input(page)).toHaveAttribute("placeholder", placeholder);
        await expect(input(page)).toHaveValue("");
        await expect(input(page)).toBeFocused();
        await expect(box(page)).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(box(page)).toHaveCount(0);
        await settled(page);
    }
});

test("a command run while the bar is open replaces it", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await settled(page);
    await openBox(page, "Control+.");
    await page.evaluate(() => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        return window.zed!.getService("command").exec("Navigate:Goto", edit, edit.getSession());
    });
    await settled(page);
    await expect(box(page)).toHaveCount(1);
    await expect(input(page)).toHaveAttribute("placeholder", "Path");
    await expect(input(page)).toBeFocused();
});

test("an open menu closes at a click on the file tree or in the preview", async ({ page }) => {
    await traditional(page);
    const file = page.locator("#main-menu > ul > li > a", { hasText: "File" });
    const open = page.locator("#main-menu li.open");
    await file.click();
    await expect(open).toHaveCount(1);
    await clickTree(page);
    await expect(open).toHaveCount(0);
    await gotoFile(page, "/readme.md");
    await page.keyboard.insertText("# Title");
    await runCommand(page, "Split:Preview");
    await expect(page.frameLocator("#preview").getByRole("heading")).toBeVisible();
    await settled(page);
    await file.click();
    await expect(open).toHaveCount(1);
    const pane = (await page.locator("#preview").boundingBox())!;
    await page.mouse.click(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await expect(open).toHaveCount(0);
});

test("the list is for what was typed last, also when the answer for something typed before comes later", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        await fs.writeFile("/a.txt", "needle");
        await fs.writeFile("/b.txt", "b");
    });
    await runCommand(page, "Navigate:Reload Filelist");
    await settled(page);
    // The names in the files are looked up in a database, which can be slow. Here the first
    // lookup, the one for the empty bar, is: it answers only when the test lets it
    await page.evaluate(() => {
        const symbol = window.zed!.getService("symbol");
        const real = symbol.getSymbols;
        const state = (window as any).slowLookup = { calls: 0, answered: false, release() {} };
        symbol.getSymbols = function (...args: unknown[]) {
            if (++state.calls > 1) {
                return real.apply(symbol, args);
            }
            return new Promise<void>((resolve) => state.release = resolve).then(() => real.apply(symbol, args)).finally(() => state.answered = true);
        };
    });
    await page.keyboard.press("Control+e");
    await expect(input(page)).toBeFocused();
    await page.keyboard.type("#needle");
    const results = page.locator("#results");
    await expect(results).toContainText("Project search: needle");
    // Now the answer for the empty bar arrives: the list of files, which is not what the bar says
    await page.evaluate(() => (window as any).slowLookup.release());
    await expect.poll(() => page.evaluate(() => (window as any).slowLookup.answered)).toBe(true);
    await settled(page);
    await expect(input(page)).toHaveValue("#needle");
    await expect(results).toContainText("Project search: needle");
    await expect(results).not.toContainText("/a.txt");
    // Enter then does what the list says, and opens no file
    await page.keyboard.press("Enter");
    await expect.poll(() => activeSession(page).then(({ value }) => value)).toMatch(/Found 1 results/);
});

/** A line of the list, as it is drawn */
const line = (page: Page, text: string) => page.locator("#results .ace_line").filter({ hasText: text }).first();
const ran = (page: Page) => page.evaluate(() => (window as any).ran as string[]);

/** The command bar with "Select:" in it and its list drawn. The commands that run from here on are kept in `ran` */
async function selectCommands(page: Page) {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.txt");
    await settled(page);
    await openBox(page, "Control+.");
    await page.evaluate(() => {
        const ran: string[] = (window as any).ran = [];
        const command = window.zed!.getService("command");
        const exec = command.exec;
        command.exec = function (...args: unknown[]) {
            ran.push(args[0] as string);
            return exec.apply(command, args);
        };
    });
    await page.keyboard.type("Select:");
    await expect(line(page, "Select:Duplicate")).toBeVisible();
    await expect(line(page, "Select:All")).toHaveAttribute("aria-setsize", "18");
}

/**
 * ACE draws nothing in the list until `draw` is called, as in the moment before a frame. Its frames
 * come and go as ever, also one that was asked for before this or comes only after `draw`: what they
 * would have drawn is noted, and asked for again by `draw`
 */
async function holdDrawing(page: Page) {
    await page.evaluate(() => {
        const loop = (window as any).popup.renderer.$loop;
        const render = loop.onRender;
        let held = 0;
        loop.onRender = (changes: number) => { held |= changes; };
        (window as any).draw = () => {
            loop.onRender = render;
            loop.schedule(held);
        };
    });
}
const draw = (page: Page) => page.evaluate(() => (window as any).draw());
const listed = (page: Page) => page.evaluate(() => (window as any).popup.data.map((entry: { name: string }) => entry.name) as string[]);

async function pointAt(page: Page, text: string) {
    const area = (await line(page, text).boundingBox())!;
    await page.mouse.move(area.x + 50, area.y + area.height / 2);
}

/** Some files, and a goto bar whose list arrives when the test lets it, once `hold` was called */
async function slowFiles(page: Page) {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        for (const name of ["one.txt", "two.txt", "three.txt", "four.txt"]) {
            await fs.writeFile("/" + name, name);
        }
    });
    await runCommand(page, "Navigate:Reload Filelist");
    await settled(page);
    await gotoFile(page, "/one.txt");
    await settled(page);
    await page.evaluate(() => {
        const symbol = window.zed!.getService("symbol");
        const real = symbol.getSymbols;
        let waiting: (() => void)[] | null = null;
        (window as any).hold = () => { waiting = []; };
        (window as any).letGo = () => {
            waiting!.forEach((answer) => answer());
            waiting = null;
        };
        // The list of files waits for the names in the files, which are looked up in a database
        symbol.getSymbols = async function (...args: unknown[]) {
            if (waiting) {
                await new Promise<void>((resolve) => waiting!.push(resolve));
            }
            return real.apply(symbol, args);
        };
    });
    await openBox(page, "Control+e");
    await expect(line(page, "/three.txt")).toBeVisible();
}
const hold = (page: Page) => page.evaluate(() => (window as any).hold());
const letGo = (page: Page) => page.evaluate(() => (window as any).letGo());
const opened = (page: Page) => activeSession(page).then(({ filename }) => filename);

test("Enter runs the command for the whole text, also when it is let go before the last letter", async ({ page }) => {
    await selectCommands(page);
    await page.keyboard.down("A");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.up("A");
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => ran(page)).toEqual(["Select:All"]);
});

test("Enter runs the highlighted command, also when it is let go before the arrow key", async ({ page }) => {
    await selectCommands(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.down("ArrowDown");
    const highlighted = await input(page).inputValue();
    expect(highlighted).toBe((await listed(page))[2]);
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.up("ArrowDown");
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => ran(page)).toEqual([highlighted]);
});

test("Enter does nothing when the text changes before it is let go", async ({ page }) => {
    await selectCommands(page);
    await page.keyboard.down("Enter");
    await page.keyboard.press("A");
    await page.keyboard.up("Enter");
    await settled(page);
    await expect(input(page)).toHaveValue("Select:A");
    expect(await ran(page)).toEqual([]);
    await page.keyboard.press("Enter");
    await expect.poll(() => ran(page)).toEqual(["Select:All"]);
});

test("a click runs the command that is seen, also when the next list is not drawn yet", async ({ page }) => {
    await selectCommands(page);
    await pointAt(page, "Select:All");
    await holdDrawing(page);
    await page.keyboard.type("A");
    // The next list has another command at that place
    await expect.poll(() => listed(page)).not.toHaveLength(18);
    expect((await listed(page))[1]).not.toBe("Select:All");
    await page.mouse.down();
    await page.mouse.up();
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => ran(page)).toEqual(["Select:All"]);
});

test("a click is not lost when a shorter list is drawn before the button is let go", async ({ page }) => {
    await selectCommands(page);
    await pointAt(page, "Select:All");
    await holdDrawing(page);
    await page.keyboard.type("All");
    await expect.poll(() => listed(page)).toEqual(["Select:All"]);
    await page.mouse.down();
    await draw(page);
    await expect(page.locator("#results .ace_line")).toHaveCount(1);
    await page.mouse.up();
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => ran(page)).toEqual(["Select:All"]);
});

test("a click on a command that the next list does not have runs that command", async ({ page }) => {
    await selectCommands(page);
    await pointAt(page, "Select:Duplicate");
    await holdDrawing(page);
    await page.keyboard.type("All");
    await expect.poll(() => listed(page)).toEqual(["Select:All"]);
    await page.mouse.down();
    await draw(page);
    await expect(page.locator("#results .ace_line")).toHaveCount(1);
    await page.mouse.up();
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => ran(page)).toEqual(["Select:Duplicate"]);
});

test("a button that is let go outside the list chooses nothing", async ({ page }) => {
    await selectCommands(page);
    await pointAt(page, "Select:All");
    await page.mouse.down();
    const field = (await input(page).boundingBox())!;
    await page.mouse.move(field.x + 20, field.y + 5);
    await page.mouse.up();
    await settled(page);
    await expect(box(page)).toHaveCount(1);
    await expect(input(page)).toBeFocused();
    expect(await ran(page)).toEqual([]);
});

test("Enter waits for the list of files for what was typed", async ({ page }) => {
    await slowFiles(page);
    await hold(page);
    await page.keyboard.type("three");
    await page.keyboard.press("Enter");
    // The list for the empty bar is still there, and is not chosen from
    await settled(page);
    await expect(box(page)).toHaveCount(1);
    expect(await opened(page)).toBe("/one.txt");
    await letGo(page);
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => opened(page)).toBe("/three.txt");
});

test("an Enter that waits for its list is given up when the text changes or the bar is closed", async ({ page }) => {
    await slowFiles(page);
    await hold(page);
    await page.keyboard.type("thre");
    await page.keyboard.press("Enter");
    await page.keyboard.type("e");
    await letGo(page);
    await expect(page.locator("#results .ace_line")).toHaveCount(1);
    await settled(page);
    await expect(input(page)).toHaveValue("three");
    expect(await opened(page)).toBe("/one.txt");

    await hold(page);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(box(page)).toHaveCount(0);
    await letGo(page);
    await settled(page);
    expect(await opened(page)).toBe("/one.txt");
});

test("a click opens the file that was pressed when the list changes before the button is let go", async ({ page }) => {
    await slowFiles(page);
    await hold(page);
    await page.keyboard.type("t");
    // The first line, which is highlighted as it is; the next list has another one there
    const first = (await listed(page))[0];
    await pointAt(page, first);
    await page.mouse.down();
    await letGo(page);
    await expect.poll(() => listed(page).then((names) => names[0])).not.toBe(first);
    // It is drawn while the button is still down
    await expect(page.locator("#results .ace_line").first()).toContainText((await listed(page))[0]);
    await page.mouse.up();
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => opened(page)).toBe(first);
});

test("a click opens the file that is seen while the list for the text is awaited", async ({ page }) => {
    await slowFiles(page);
    await hold(page);
    await page.keyboard.type("two");
    await line(page, "/three.txt").click({ force: true });
    await expect(box(page)).toHaveCount(0);
    await letGo(page);
    await expect.poll(() => opened(page)).toBe("/three.txt");
});

test("text that comes without a key renews the list, and Enter runs what it says", async ({ page }) => {
    await selectCommands(page);
    await page.keyboard.press("Control+a");
    // As pasting from a menu does
    await page.keyboard.insertText("Select:All");
    await expect.poll(() => listed(page)).toEqual(["Select:All"]);
    await page.keyboard.press("Enter");
    await expect.poll(() => ran(page)).toEqual(["Select:All"]);
});

test("text that is cut and pasted with the keys renews the list", async ({ page }) => {
    await selectCommands(page);
    await page.keyboard.type("All");
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+x");
    await expect(input(page)).toHaveValue("");
    await expect.poll(() => listed(page)).not.toHaveLength(1);
    await page.keyboard.press("Control+v");
    await expect(input(page)).toHaveValue("Select:All");
    await expect.poll(() => listed(page)).toEqual(["Select:All"]);
    await page.keyboard.press("Enter");
    await expect.poll(() => ran(page)).toEqual(["Select:All"]);
});

test("the list follows text that is being composed, and the Enter that ends the composing chooses nothing", async ({ page }) => {
    await selectCommands(page);
    const cdp = await page.context().newCDPSession(page);
    const key = { key: "Enter", code: "Enter" };
    await cdp.send("Input.imeSetComposition", { text: "Al", selectionStart: 2, selectionEnd: 2 });
    await expect(input(page)).toHaveValue("Select:Al");
    await expect.poll(() => listed(page).then((names) => names[0])).toBe("Select:All");
    await cdp.send("Input.imeSetComposition", { text: "All", selectionStart: 3, selectionEnd: 3 });
    await expect.poll(() => listed(page)).toEqual(["Select:All"]);
    // An input method takes the key: it goes down as 229, and up as Enter
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, windowsVirtualKeyCode: 229 });
    await cdp.send("Input.insertText", { text: "All" });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key, windowsVirtualKeyCode: 13 });
    await settled(page);
    await expect(input(page)).toHaveValue("Select:All");
    expect(await ran(page)).toEqual([]);
    await page.keyboard.press("Enter");
    await expect.poll(() => ran(page)).toEqual(["Select:All"]);
});

test("the ordinary ways to choose: Enter, arrows, Tab and Shift-Tab, a click", async ({ page }) => {
    await selectCommands(page);
    const names = await listed(page);
    const again = async () => {
        await expect(box(page)).toHaveCount(0);
        await settled(page);
        await openBox(page, "Control+.");
        await page.keyboard.type("Select:");
        await expect(line(page, "Select:All")).toHaveAttribute("aria-setsize", "18");
        // The commands that were used last come first
        return listed(page);
    };
    const expected: string[] = [names[0]];
    await page.keyboard.press("Enter");
    await expect.poll(() => ran(page)).toEqual(expected);

    let now = await again();
    expected.push("Command:Enter Command", now[1]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await expect(input(page)).toHaveValue(now[1]);
    await page.keyboard.press("Enter");
    await expect.poll(() => ran(page)).toEqual(expected);

    now = await again();
    expected.push("Command:Enter Command", now[1]);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(input(page)).toHaveValue(now[1]);
    await page.keyboard.press("Enter");
    await expect.poll(() => ran(page)).toEqual(expected);

    now = await again();
    expected.push("Command:Enter Command", now[3]);
    await line(page, now[3]).click({ force: true });
    await expect(box(page)).toHaveCount(0);
    await expect.poll(() => ran(page)).toEqual(expected);
});

test("Tab completes a part of a path, Backspace takes one away, and Enter opens the file", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        await fs.writeFile("/source/deep/inner.txt", "inner");
        await fs.writeFile("/source/outer.txt", "outer");
    });
    await runCommand(page, "Navigate:Reload Filelist");
    await settled(page);
    await openBox(page, "Control+e");
    await page.keyboard.type("/so");
    await page.keyboard.press("Tab");
    await expect(input(page)).toHaveValue("/source/");
    await page.keyboard.type("de");
    await page.keyboard.press("Tab");
    await expect(input(page)).toHaveValue("/source/deep/");
    await expect(line(page, "/source/deep/inner.txt")).toBeVisible();
    await expect(line(page, "/source/outer.txt")).toHaveCount(0);
    await page.keyboard.press("Backspace");
    await expect(input(page)).toHaveValue("/source/");
    await expect(line(page, "/source/outer.txt")).toBeVisible();
    await page.keyboard.type("outer.txt");
    await page.keyboard.press("Enter");
    await expect.poll(() => opened(page)).toBe("/source/outer.txt");
});
