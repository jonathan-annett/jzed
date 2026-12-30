/** The context menu of the file tree. */
import type { Locator, Page } from "@playwright/test";
import { test, expect, openProject, gotoFile, runCommand, activeSession, waitForSave } from "./fixtures";
import { EVIL_CSS, writeFile, writeUserConfig } from "./extension";
import { fileList, openFolder, read, write } from "./local_folder";
import { sharedFolder } from "./session_relay";

const tree = (page: Page) => page.locator("#file-tree");
const node = (page: Page, title: string) => tree(page).locator("a.dynatree-title", { hasText: new RegExp("^" + title + "$") });
const menu = (page: Page) => page.getByRole("menu");
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
/** What `ui.prompt` shows */
const asked = (page: Page) => page.locator("#dialog");
const labels = (page: Page) => page.getByRole("menuitem").evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")));

async function showTree(page: Page) {
    await runCommand(page, "Navigate:File Tree");
    // Until it has taken the focus, the tree opens nothing
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
}

/** The tree stays, so that it is there after an entry was used */
async function project(page: Page, files = ["/a.js", "/b.js", "/src/c.js"]) {
    await openProject(page, "scratch:");
    for (const path of files) {
        await gotoFile(page, path);
        await page.keyboard.type("// " + path);
        await waitForSave(page);
    }
    await writeUserConfig(page, "{ preferences: { persistentTree: true } }");
    await expect(node(page, "a\\.js")).toBeVisible();
    await showTree(page);
}

async function rightClick(page: Page, target: Locator) {
    await target.click({ button: "right" });
    await expect(menu(page)).toBeVisible();
}

const exists = (page: Page, path: string) =>
    page.evaluate((path) => (window.zed!.getService("fs").listFiles() as Promise<string[]>).then((all) => all.includes(path)), path);

test("right click opens the menu for that entry; Escape and a press outside give the entry the keyboard", async ({ page }) => {
    await project(page);
    const before = (await activeSession(page)).filename;
    await rightClick(page, node(page, "a\\.js"));
    await expect(menu(page)).toHaveAttribute("aria-label", "a.js");
    expect(await labels(page)).toEqual(["Open", "Open in Split", "Rename…", "Delete…", "Copy Path"]);
    await expect(item(page, "Open")).toBeFocused();
    // Looking at the menu opens nothing
    expect((await activeSession(page)).filename).toBe(before);
    await page.keyboard.press("ArrowUp");
    await expect(item(page, "Copy Path")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(item(page, "Open")).toBeFocused();
    await page.keyboard.press("End");
    await expect(item(page, "Copy Path")).toBeFocused();
    await page.keyboard.press("Home");
    await page.keyboard.press("d");
    await expect(item(page, "Delete…")).toBeFocused();
    await page.keyboard.press("o");
    await expect(item(page, "Open")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await expect(node(page, "a\\.js")).toBeFocused();
    await expect(tree(page)).toBeVisible();

    await rightClick(page, node(page, "b\\.js"));
    await page.mouse.click(900, 500);
    await expect(menu(page)).toHaveCount(0);
    await expect(node(page, "b\\.js")).toBeFocused();

    for (const close of [() => page.keyboard.press("Tab"), () => page.mouse.wheel(0, 100), () => page.setViewportSize({ width: 1000, height: 700 }),
        () => page.evaluate(() => void window.dispatchEvent(new Event("blur")))]) {
        await rightClick(page, node(page, "a\\.js"));
        await page.mouse.move(900, 500);
        await close();
        await expect(menu(page)).toHaveCount(0);
        await expect(node(page, "a\\.js")).toBeFocused();
    }
});

test("scrolling the tree closes it", async ({ page }) => {
    await project(page);
    await rightClick(page, node(page, "a\\.js"));
    await tree(page).locator("ul.dynatree-container").evaluate((list) => {
        (list as HTMLElement).style.height = "30px";
        list.scrollTop = 20;
    });
    await expect(menu(page)).toHaveCount(0);
});

test("a file that went from a project without stat, and a name that would open another file", async ({ page }) => {
    await project(page, ["/a.js", "/n"]);
    await page.evaluate(async () => {
        await window.zed!.getService("fs").writeFile("/n:1", "other");
        await window.zed!.getService("goto").fetchFileList();
    });
    await showTree(page);
    await rightClick(page, node(page, "a\\.js"));
    // Gone, and nobody was told
    await page.evaluate(() => window.zed!.getService("fs").deleteFile("/a.js"));
    await item(page, "Rename…").click();
    await expect(page.locator("#data-notices")).toContainText("/a.js is not there any more.");
    await expect(asked(page)).toHaveCount(0);
    expect(await exists(page, "/a.js")).toBe(false);

    // The editor reads "/n:1" as line 1 of "/n"
    await rightClick(page, node(page, "n:1"));
    await item(page, "Rename…").click();
    await expect(page.locator("#data-notices")).toContainText("/n:1 could not be opened to be renamed.");
    await expect(asked(page)).toHaveCount(0);
});

test("the menu key and Shift+F10 open it on the focused entry, and Return chooses", async ({ page }) => {
    await project(page);
    for (const key of ["ContextMenu", "Shift+F10"]) {
        await node(page, "b\\.js").focus();
        await page.keyboard.press(key);
        await expect(menu(page)).toHaveAttribute("aria-label", "b.js");
        await expect(item(page, "Open")).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(node(page, "b\\.js")).toBeFocused();
    }
    await page.keyboard.press("Shift+F10");
    await expect(item(page, "Open")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe("/b.js");
    await expect(page.locator("#editor0 textarea")).toBeFocused();
});

test("Rename and Delete ask as their commands do, for the file of the menu", async ({ page }) => {
    await project(page);
    await gotoFile(page, "/b.js");
    await rightClick(page, node(page, "a\\.js"));
    await item(page, "Delete…").click();
    await expect(asked(page)).toContainText("Are you sure you want to delete /a.js?");
    await asked(page).getByText("Cancel").click();
    expect(await exists(page, "/a.js")).toBe(true);
    expect((await activeSession(page)).filename).toBe("/b.js");

    await rightClick(page, node(page, "a\\.js"));
    await item(page, "Delete…").press("Enter");
    // The release of that Return has answered nothing
    await page.waitForTimeout(300);
    await expect(asked(page)).toBeVisible();
    await asked(page).getByText("OK").click();
    await expect.poll(() => exists(page, "/a.js")).toBe(false);
    await expect(node(page, "a\\.js")).toHaveCount(0);
    expect((await activeSession(page)).filename).toBe("/b.js");
    await expect(page.locator(".info").filter({ hasText: "Deleting" })).toHaveCount(0);

    await rightClick(page, node(page, "b\\.js"));
    await item(page, "Rename…").click();
    await expect(asked(page).locator("input")).toHaveValue("/b.js");
    await asked(page).locator("input").fill("/renamed.js");
    await asked(page).getByText("OK").click();
    await expect.poll(() => activeSession(page).then((s) => [s.filename, s.value])).toEqual(["/renamed.js", "// /b.js"]);
    await expect(node(page, "renamed\\.js")).toBeVisible();
    expect(await exists(page, "/b.js")).toBe(false);
});

test("a folder: a new file in it, and Delete with the two questions of Delete Tree; the root", async ({ page }) => {
    await project(page);
    await rightClick(page, node(page, "src"));
    expect(await labels(page)).toEqual(["New File Here…", "Delete…", "Copy Path"]);
    await item(page, "New File Here…").click();
    await expect(page.locator("#gotoinput")).toHaveValue("/src/");
    await page.keyboard.press("Escape");

    await rightClick(page, node(page, "src"));
    await item(page, "Delete…").click();
    await expect(asked(page).locator("input")).toHaveValue("/src");
    await asked(page).getByText("OK").click();
    await expect(asked(page)).toContainText("Are you sure you want to delete all files under /src?");
    await asked(page).getByText("Cancel").click();
    expect(await exists(page, "/src/c.js")).toBe(true);

    const box = (await tree(page).boundingBox())!;
    await page.mouse.click(box.x + 40, box.y + box.height - 40, { button: "right" });
    await expect(menu(page)).toHaveAttribute("aria-label", "Project");
    expect(await labels(page)).toEqual(["New File Here…", "Serve This Project"]);
    await item(page, "New File Here…").click();
    await expect(page.locator("#gotoinput")).toHaveValue("/");
});

test("Serve This Project runs the command of the static server", async ({ page }) => {
    await project(page);
    const box = (await tree(page).boundingBox())!;
    await page.mouse.click(box.x + 40, box.y + box.height - 40, { button: "right" });
    await item(page, "Serve This Project").click();
    await expect(page.locator("dialog")).toContainText("Serve a project you have not trusted?");
    await page.keyboard.press("Escape");
});

test("Copy Path puts the path within the project on the clipboard, or says that it could not", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await project(page);
    await node(page, "src").focus();
    await page.keyboard.press("ArrowRight");
    await rightClick(page, node(page, "c\\.js"));
    await item(page, "Copy Path").click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("src/c.js");
    await expect(node(page, "c\\.js")).toBeFocused();

    await page.evaluate(() => {
        navigator.clipboard.writeText = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    });
    await rightClick(page, node(page, "src"));
    await item(page, "Copy Path").click();
    await expect(page.locator("#data-notices")).toContainText("The browser did not let the path be copied.");
});

test("Open in Split shows the file in a second pane and leaves the first", async ({ page }) => {
    await project(page);
    await gotoFile(page, "/b.js");
    await rightClick(page, node(page, "a\\.js"));
    await item(page, "Open in Split").click();
    await expect.poll(() => page.evaluate(() => window.zed!.getService("editor").getEditors().map((e: any) => e.getSession().filename)))
        .toEqual(["/b.js", "/a.js"]);
    expect((await activeSession(page)).filename).toBe("/a.js");
});

const preview = (page: Page) => page.frameLocator("#preview").locator("body");
const splitState = (page: Page) => page.evaluate(() => String(window.zed!.getService("state").get("split")));

test("Open as Preview is there for files whose mode has a preview, by what the configuration says", async ({ page }) => {
    await project(page, ["/a.js"]);
    for (const path of ["/notes.plain", "/plain", "/read.md", "/read.txt", "/page.html", "/dir.md/c.js"]) {
        await writeFile(page, "fs", path, "text");
    }
    await page.evaluate(() => window.zed!.getService("goto").fetchFileList());
    await expect(node(page, "plain")).toBeVisible();
    const withIt = ["Open", "Open in Split", "Open as Preview", "Rename…", "Delete…", "Copy Path"];
    const without = withIt.filter((label) => label !== "Open as Preview");
    const labelsOf = async (title: string) => {
        await rightClick(page, node(page, title));
        const found = await labels(page);
        await page.keyboard.press("Escape");
        await expect(menu(page)).toHaveCount(0);
        return found;
    };
    // The shipped configuration opens .txt as Markdown
    for (const title of ["read\\.md", "read\\.txt", "page\\.html"]) {
        expect(await labelsOf(title), title).toEqual(withIt);
    }
    for (const title of ["a\\.js", "notes\\.plain", "plain"]) {
        expect(await labelsOf(title), title).toEqual(without);
    }
    expect(await labelsOf("dir\\.md")).toEqual(["New File Here…", "Delete…", "Copy Path"]);

    // Not a list of endings: an ending given to the mode, and the mode chosen for an open file
    await writeUserConfig(page, `{ preferences: { persistentTree: true }, handlers: { preview: ["Tools:Preview"] },
        modes: { markdown: { extensions: ["plain"] } } }`);
    expect(await labelsOf("notes\\.plain")).toEqual(withIt);
    // Asked to preview everything, which this command does not do for a file without a mode
    expect(await labelsOf("plain")).toEqual(without);
    await writeUserConfig(page, "{ preferences: { persistentTree: true } }");
    expect(await labelsOf("notes\\.plain")).toEqual(without);
    await gotoFile(page, "/notes.plain");
    await runCommand(page, "Configuration:Mode:Markdown");
    expect(await labelsOf("notes\\.plain")).toEqual(withIt);
});

test("Open as Preview opens the file beside its preview, also from the keyboard and when it is shown already", async ({ page }) => {
    await project(page, ["/a.js"]);
    for (const [path, text] of [["/one.md", "# First heading"], ["/two.md", "# Second heading"]] as const) {
        await writeFile(page, "fs", path, text);
    }
    await page.evaluate(() => window.zed!.getService("goto").fetchFileList());
    await rightClick(page, node(page, "one\\.md"));
    await item(page, "Open as Preview").click();
    await expect(preview(page).locator("h1")).toHaveText("First heading", { timeout: 15_000 });
    await expect(page.locator("#preview-wrapper")).toBeVisible();
    expect((await activeSession(page)).filename).toBe("/one.md");
    await expect(page.locator("#editor0 textarea")).toBeFocused();
    expect(await splitState(page)).toBe("preview-0");

    // The command would make it narrower now
    await node(page, "two\\.md").focus();
    await page.keyboard.press("Shift+F10");
    await expect(item(page, "Open")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(item(page, "Open as Preview")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(preview(page).locator("h1")).toHaveText("Second heading", { timeout: 15_000 });
    expect((await activeSession(page)).filename).toBe("/two.md");
    await expect(page.locator("#editor0 textarea")).toBeFocused();
    expect(await splitState(page)).toBe("preview-0");

    // From the second of two panes
    await runCommand(page, "Split:Vertical Two");
    await expect(page.locator("#preview-wrapper")).toBeHidden();
    await rightClick(page, node(page, "one\\.md"));
    await item(page, "Open as Preview").click();
    await expect(preview(page).locator("h1")).toHaveText("First heading", { timeout: 15_000 });
    expect((await activeSession(page)).filename).toBe("/one.md");
    await expect(page.locator("#editor0 textarea")).toBeFocused();
    // Asking for it trusted nothing
    expect(await page.evaluate(() => localStorage.getItem("zedTrustedProjects"))).toBeNull();
});

test("Open as Preview of a file that is gone opens no preview", async ({ page }) => {
    await project(page, ["/a.js", "/read.md"]);
    await gotoFile(page, "/a.js");
    await showTree(page);
    await rightClick(page, node(page, "read\\.md"));
    await page.evaluate(() => window.zed!.getService("fs").deleteFile("/read.md"));
    await item(page, "Open as Preview").click();
    await expect(page.locator("#data-notices")).toContainText("/read.md is not there any more.");
    expect(await splitState(page)).toBe("1");
    expect((await activeSession(page)).filename).toBe("/a.js");
});

test("an entry that went away while the menu was open does nothing; a changed list closes the menu", async ({ page }) => {
    await openFolder(page, { "a.js": "a", "b.js": "b" });
    await gotoFile(page, "/b.js");
    await showTree(page);
    const remove = (name: string) => page.evaluate(async (name) => {
        await (await (await navigator.storage.getDirectory()).getDirectoryHandle("project")).removeEntry(name);
    }, name);
    for (const action of ["Rename…", "Delete…", "Open"]) {
        await write(page, "/a.js", "a");
        await runCommand(page, "Navigate:Reload Filelist");
        await showTree(page);
        await rightClick(page, node(page, "a\\.js"));
        // Gone on disk, and the editor's list does not know yet
        await remove("a.js");
        await item(page, action).click();
        await expect(page.locator("#data-notices")).toContainText("/a.js is not there any more.");
        await expect(asked(page)).toHaveCount(0);
        expect((await activeSession(page)).filename).toBe("/b.js");
        expect(await read(page, "/a.js")).toBeNull();
    }
    await write(page, "/a.js", "a");
    await runCommand(page, "Navigate:Reload Filelist");
    await showTree(page);
    await rightClick(page, node(page, "a\\.js"));
    await remove("a.js");
    await page.evaluate(() => window.zed!.getService("goto").fetchFileList());
    await expect(menu(page)).toHaveCount(0);
    await expect(node(page, "a\\.js")).toHaveCount(0);
    expect(await page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
});

test("a shared session: what cannot be done there is disabled, with the reason", async ({ page }) => {
    const { holder } = await sharedFolder(page, { "a.txt": "one\n", "src/b.js": "var two;\n", "x.png": 10 }, ["a.txt"]);
    await expect.poll(() => fileList(page)).toContain("/x.png");
    await showTree(page);
    await rightClick(page, node(page, "a\\.txt"));
    for (const [name, reason] of [["Rename…", "Renaming a file"], ["Delete…", "Deleting a file"]] as const) {
        await expect(item(page, name)).toHaveAttribute("aria-disabled", "true");
        await expect(item(page, name)).toHaveAccessibleDescription(`${reason} can only be done on the computer that shares the folder, not from a shared session`);
        await item(page, name).click({ force: true });
        await item(page, name).press("Enter");
        await expect(menu(page)).toBeVisible();
    }
    await expect(item(page, "Open")).not.toHaveAttribute("aria-disabled", "true");
    await expect(asked(page)).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Listed only, and not text
    await rightClick(page, node(page, "x\\.png not text"));
    for (const name of ["Open", "Open in Split"]) {
        await expect(item(page, name)).toHaveAccessibleDescription("This file cannot be opened here: not text");
        await item(page, name).click({ force: true });
    }
    await expect(menu(page)).toBeVisible();
    expect(holder.asked).toEqual([]);
    await page.keyboard.press("Escape");

    await rightClick(page, node(page, "src"));
    await expect(item(page, "Delete…")).toHaveAttribute("aria-disabled", "true");
    await expect(item(page, "New File Here…")).not.toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    const box = (await tree(page).boundingBox())!;
    await page.mouse.click(box.x + 40, box.y + box.height - 40, { button: "right" });
    await expect(item(page, "Serve This Project")).toHaveAccessibleDescription(/cannot be served/);
});

test("a read-only project says so", async ({ page }) => {
    await openProject(page, "manual:");
    await showTree(page);
    await rightClick(page, tree(page).locator("a.dynatree-title", { hasText: /\.md$/ }).first());
    await expect(item(page, "Rename…")).toHaveAccessibleDescription("This project is read-only: nothing in it can be renamed");
    await expect(item(page, "Delete…")).toHaveAttribute("aria-disabled", "true");
    await expect(item(page, "Open")).not.toHaveAttribute("aria-disabled", "true");
});

test("elsewhere the browser's menu stays, and a script cannot open the tree's", async ({ page }) => {
    await project(page);
    await page.evaluate(() => window.addEventListener("contextmenu", (event) => {
        setTimeout(() => (window as any).prevented.push(event.defaultPrevented));
    }, true));
    await page.evaluate(() => ((window as any).prevented = []));
    const prevented = () => page.evaluate(() => (window as any).prevented as boolean[]);
    await page.locator("#editor0 .ace_content").click({ button: "right" });
    await expect.poll(prevented).toEqual([false]);
    await page.keyboard.press("Escape");
    // A question of the editor
    await runCommand(page, "File:Delete");
    await asked(page).click({ button: "right" });
    await expect.poll(prevented).toEqual([false, false]);
    await asked(page).getByText("Cancel").click();
    await node(page, "a\\.js").click({ button: "right" });
    await expect.poll(prevented).toEqual([false, false, true]);
    // The menu is loaded on first use: Escape before it is there would not be for it
    await expect(menu(page)).toBeVisible();
    // Nor can a script choose in it
    await item(page, "Delete…").evaluate((el) => (el as HTMLElement).click());
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);

    const untouched = await node(page, "a\\.js").evaluate((el) => {
        const made = [new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
            new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
            new PointerEvent("pointerdown", { pointerType: "touch", isPrimary: true, bubbles: true })];
        return made.map((event) => el.dispatchEvent(event));
    });
    expect(untouched).toEqual([true, true, true]);
    await page.waitForTimeout(800);
    await expect(menu(page)).toHaveCount(0);
});

test("style sheets of the configuration cannot hide the menu or change what it says", async ({ page }) => {
    await project(page);
    await rightClick(page, node(page, "a\\.js"));
    await writeFile(page, "configfs", "/user.css", EVIL_CSS);
    await expect.poll(() => page.locator("#user-css").textContent()).toContain("Harmless");
    const seen = await item(page, "Delete…").evaluate((el) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        const inside = document.elementFromPoint(x, y)?.shadowRoot?.elementFromPoint(x, y);
        return {
            readable: parseFloat(style.fontSize) >= 11 && style.visibility === "visible" && style.opacity === "1" && style.direction === "ltr",
            clear: style.color !== "rgba(0, 0, 0, 0)", onTop: !!inside && el.contains(inside)
        };
    });
    expect(seen).toEqual({ readable: true, clear: true, onTop: true });
});

const HOSTILE = "&lt;img src=x&gt;.txt";

test("names are text and long ones are cut", async ({ page }) => {
    const long = "x".repeat(200);
    const { holder } = await sharedFolder(page, {}, [], { honours: false });
    holder.doc.transact(() => {
        holder.list.set("0", [HOSTILE, long].map((path) => [path, 1, ""]));
        holder.meta.set("listInfo", { count: 2, cut: false });
    });
    await expect.poll(() => fileList(page)).toEqual(expect.arrayContaining(["/" + HOSTILE, "/" + long]));
    await showTree(page);
    await rightClick(page, tree(page).locator("a.dynatree-title", { hasText: "img src" }));
    await expect(menu(page)).toHaveAttribute("aria-label", HOSTILE);
    await expect(page.locator("[data-editor-modal] img")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await rightClick(page, tree(page).locator("a.dynatree-title", { hasText: "xxx" }));
    await expect(menu(page)).toHaveAttribute("aria-label", "x".repeat(80) + "…");
});

test("light and dark follow the theme", async ({ page }) => {
    await project(page);
    const back = () => page.locator("dialog").evaluate((el) => getComputedStyle(el).backgroundColor);
    for (const [theme, colour] of [["chrome", "rgb(255, 255, 255)"], ["monokai", "rgb(38, 38, 38)"]]) {
        await writeUserConfig(page, `{ preferences: { persistentTree: true, editorTheme: "${theme}" } }`);
        await showTree(page);
        await rightClick(page, node(page, "a\\.js"));
        expect(await back()).toBe(colour);
        await page.keyboard.press("Escape");
    }
});

test.describe("on a narrow touch screen", () => {
    test.use({ viewport: { width: 360, height: 640 }, hasTouch: true });

    test("a long press opens the menu, inside the window, and its end chooses nothing", async ({ page, context }) => {
        await project(page);
        const cdp = await context.newCDPSession(page);
        const touch = (type: "touchStart" | "touchEnd", x = 0, y = 0) =>
            cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
        const box = (await node(page, "b\\.js").boundingBox())!;
        // A tap is not a long press
        await touch("touchStart", box.x + 5, box.y + 5);
        await touch("touchEnd");
        await page.waitForTimeout(900);
        await expect(menu(page)).toHaveCount(0);
        // A finger that moves is not a long press
        await touch("touchStart", box.x + 5, box.y + 5);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: box.x + 45, y: box.y + 45 }] });
        await page.waitForTimeout(900);
        await touch("touchEnd");
        await expect(menu(page)).toHaveCount(0);
        await gotoFile(page, "/a.js");
        await showTree(page);
        const before = (await activeSession(page)).filename;
        await touch("touchStart", box.x + box.width / 2, box.y + box.height / 2);
        await expect(menu(page)).toBeVisible();
        await touch("touchEnd");
        await page.waitForTimeout(300);
        await expect(menu(page)).toHaveAttribute("aria-label", "b.js");
        expect((await activeSession(page)).filename).toBe(before);
        const shown = (await page.locator("dialog").boundingBox())!;
        expect(shown.x).toBeGreaterThanOrEqual(0);
        expect(shown.x + shown.width).toBeLessThanOrEqual(360);
        expect(shown.y + shown.height).toBeLessThanOrEqual(640);
        await item(page, "Open").tap();
        await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe("/b.js");
    });

    test("at the edges of the window the menu stays inside it", async ({ page }) => {
        await project(page);
        await node(page, "a\\.js").dispatchEvent("mouseover");
        for (const [x, y] of [[359, 639], [1, 639]]) {
            await page.mouse.click(Math.min(x!, 60), 600, { button: "right" });
            await expect(menu(page)).toBeVisible();
            const shown = (await page.locator("dialog").boundingBox())!;
            expect(shown.x + shown.width).toBeLessThanOrEqual(360);
            expect(shown.y + shown.height).toBeLessThanOrEqual(y! + 1);
            await page.keyboard.press("Escape");
        }
    });
});
