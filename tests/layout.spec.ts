/**
 * The window is filled: the file tree reaches the bottom of it, and nowhere
 * does a background show that no theme chose. (The editors paint none of their
 * own: the editor theme's class is on the body, whose colour shows through.)
 *
 * Headless Chrome hides scroll bars unless told not to, and a hidden scroll bar
 * takes no room. These tests keep them, as a Mac with "always show scroll bars"
 * or a Windows machine does.
 */
import { existsSync } from "node:fs";
import type { Page } from "@playwright/test";
import editorThemes from "../app/config/default/editor_themes.json" with { type: "json" };
import { test, expect, openProject, waitForProject, gotoFile, runCommand } from "./fixtures";
import { writeFile, writeUserConfig } from "./extension";

const chromePath = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
test.use({
    launchOptions: {
        ignoreDefaultArgs: ["--hide-scrollbars"],
        ...(existsSync(chromePath) ? { executablePath: chromePath } : {})
    }
});

const THEMES = editorThemes.editor_themes as Record<string, { dark: boolean; cssClass: string }>;
interface Look {
    menus?: boolean;
    editorTheme?: string;
    windowTheme?: string;
    nativeScrollBars?: boolean;
}

async function configure(page: Page, look: Look) {
    const { menus = true, editorTheme = "zed_dark", windowTheme = "zed_dark", nativeScrollBars = false } = look;
    await writeUserConfig(page, JSON.stringify({
        preferences: { persistentTree: true, showMenus: menus, editorTheme, windowTheme, nativeScrollBars }
    }));
    await expect(page.locator("#file-tree a.dynatree-title").first()).toBeVisible();
    await expect(page.locator("#main-menu")).toBeVisible({ visible: menus });
    await expect.poll(() => page.evaluate(() => document.body.className)).toContain(THEMES[editorTheme]!.cssClass);
}

async function open(page: Page, look: Look = {}) {
    await openProject(page, "scratch:");
    await gotoFile(page, "/a.md");
    await page.keyboard.insertText("# Heading\n\nText\n");
    await configure(page, look);
}

function command(page: Page, name: string) {
    return page.evaluate((name) => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        window.zed!.getService("command").exec(name, edit, edit.getSession());
    }, name);
}

/** Lets the layout and the drawing that follow a change happen */
function settle(page: Page) {
    return page.evaluate(() => new Promise<void>((resolve) => {
        setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())), 250);
    }));
}

interface Picture {
    width: number;
    height: number;
    data: Buffer;
}

/** The pixels of the window, as red, green, blue and alpha */
async function picture(page: Page): Promise<Picture> {
    const png = await page.screenshot({ animations: "disabled", caret: "hide" });
    const decoder = await page.context().newPage();
    const decoded = await decoder.evaluate(async (base64) => {
        const image = new Image();
        image.src = "data:image/png;base64," + base64;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        const bytes = context.getImageData(0, 0, image.width, image.height).data;
        let text = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
            text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        return { width: image.width, height: image.height, data: btoa(text) };
    }, png.toString("base64"));
    await decoder.close();
    return { ...decoded, data: Buffer.from(decoded.data, "base64") };
}

const pixel = (shot: Picture, x: number, y: number) => {
    const at = (y * shot.width + x) * 4;
    return [shot.data[at]!, shot.data[at + 1]!, shot.data[at + 2]!];
};

/** The first few points of the area that fail, with their colours */
function failing(shot: Picture, x0: number, y0: number, x1: number, y1: number, ok: (c: number[]) => boolean) {
    const found: string[] = [];
    for (let y = Math.max(0, y0); y < Math.min(shot.height, y1) && found.length < 5; y++) {
        for (let x = Math.max(0, x0); x < Math.min(shot.width, x1) && found.length < 5; x++) {
            const color = pixel(shot, x, y);
            if (!ok(color)) {
                found.push(`${x},${y} rgb(${color.join(",")})`);
            }
        }
    }
    return found;
}

/** Where the first square of 8 by 8 nearly white pixels in the area is, or null */
function whiteBlock(shot: Picture, x0: number, y0: number, x1: number, y1: number): string | null {
    // For each column, the side of the largest white square ending in the row above
    let above = new Int32Array(shot.width + 1);
    for (let y = y0; y < y1; y++) {
        const row = new Int32Array(shot.width + 1);
        for (let x = x0; x < x1; x++) {
            if (Math.min(...pixel(shot, x, y)) >= 225) {
                row[x + 1] = 1 + Math.min(row[x]!, above[x]!, above[x + 1]!);
                if (row[x + 1]! >= 8) {
                    return `ending at ${x},${y}`;
                }
            }
        }
        above = row;
    }
    return null;
}

/**
 * The tree fills its column, nothing white shows with dark themes, the tree's
 * scroll bar area has the tree's colour, and with dark themes the edges of the window
 * are dark.
 */
async function expectFilled(page: Page, context: string, dark: { editor: boolean; window: boolean }) {
    await settle(page);
    const boxes = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
        const tree = document.querySelector("#file-tree")!;
        const list = tree.querySelector("ul.dynatree-container")!;
        return {
            tree: box("#file-tree"),
            list: box("#file-tree ul.dynatree-container"),
            wrapper: box("#editor-wrapper-wrapper"),
            height: window.innerHeight,
            width: window.innerWidth,
            overflow: [tree.scrollWidth - tree.clientWidth, tree.scrollHeight - tree.clientHeight],
            color: getComputedStyle(list).backgroundColor,
            scrolls: list.scrollHeight > list.clientHeight || list.scrollWidth > list.clientWidth
        };
    });
    const { tree, list, wrapper } = boxes;
    expect([tree.left, tree.bottom], `${context}: the tree reaches the corner`).toEqual([0, boxes.height]);
    expect(tree.top, `${context}: the tree starts where the editor does`).toBe(wrapper.top);
    expect(tree.right, `${context}: the editor starts where the tree ends`).toBeCloseTo(wrapper.left, 0);
    // The border on the right is the tree's own
    expect([list.top, list.left, list.bottom, list.right], `${context}: the list fills the tree`)
        .toEqual([tree.top, tree.left, tree.bottom, tree.right - 1]);
    expect(boxes.overflow, `${context}: only the list scrolls`).toEqual([0, 0]);

    const shot = await picture(page);
    // A solid white block, too large to be part of a letter or a cursor, in a
    // part of the window that a dark theme colours
    const { x0, y0, x1, y1 } = {
        x0: dark.window ? 0 : Math.ceil(tree.right),
        y0: dark.window ? 0 : Math.ceil(wrapper.top),
        x1: dark.editor ? shot.width : Math.floor(tree.right),
        y1: shot.height
    };
    if (dark.editor || dark.window) {
        expect(whiteBlock(shot, x0, y0, x1, y1), `${context}: a white block`).toBeNull();
    }

    const treeColor = boxes.color.match(/\d+/g)!.slice(0, 3).map(Number);
    const right = Math.floor(tree.right) - 1;
    const top = Math.ceil(tree.top);
    if (boxes.scrolls) {
        // There is a thumb, so only say what must not be there
        const notWhite = (c: number[]) => !dark.window || Math.min(...c) < 225;
        expect(failing(shot, right - 20, top, right, boxes.height, notWhite), `${context}: the tree's scroll bar`).toEqual([]);
        // Below the last row of text there is only the horizontal bar
        expect(failing(shot, 0, boxes.height - 8, right, boxes.height, notWhite), `${context}: the bar at the bottom`).toEqual([]);
    } else {
        const isTree = (c: number[]) => c.every((value, i) => Math.abs(value - treeColor[i]!) <= 1);
        expect(failing(shot, right - 20, top, right, boxes.height, isTree), `${context}: the right of the tree`).toEqual([]);
        expect(failing(shot, 0, boxes.height - 20, right, boxes.height, isTree), `${context}: the bottom of the tree`).toEqual([]);
    }

    // The outermost pixels of the window: no pale line along any of them (a
    // letter cut off by the edge makes a few pale pixels, not a line)
    const edges: [string, number, number, number, number, boolean][] = [
        ["left", 0, 0, 1, shot.height, dark.window],
        ["top", 0, 0, shot.width, 1, dark.window],
        ["bottom left", 0, shot.height - 1, right, shot.height, dark.window],
        ["bottom right", right + 1, shot.height - 1, shot.width, shot.height, dark.editor],
        ["right", shot.width - 1, Math.ceil(wrapper.top) + 23, shot.width, shot.height, dark.editor]
    ];
    for (const [name, x0, y0, x1, y1, isDark] of edges) {
        if (isDark) {
            expect(paleRun(shot, x0, y0, x1, y1), `${context}: the ${name} edge`).toBeLessThan(16);
        }
    }
    const corners: [number, number, boolean][] = [
        [0, 0, dark.window], [shot.width - 1, 0, dark.window],
        [0, shot.height - 1, dark.window], [shot.width - 1, shot.height - 1, dark.editor]
    ];
    for (const [x, y, isDark] of corners) {
        if (isDark) {
            expect(Math.min(...pixel(shot, x, y)), `${context}: the corner at ${x},${y}`).toBeLessThan(200);
        }
    }
}

/** The longest run of pale pixels in a strip one pixel wide */
function paleRun(shot: Picture, x0: number, y0: number, x1: number, y1: number) {
    let run = 0;
    let longest = 0;
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            run = Math.min(...pixel(shot, x, y)) >= 200 ? run + 1 : 0;
            longest = Math.max(longest, run);
        }
    }
    return longest;
}

const DARK = { editor: true, window: true };
const LIGHT = { editor: false, window: false };

/** One, two and three splits and a preview, then other sizes of window */
async function expectFilledThroughout(page: Page, dark: typeof DARK) {
    const layouts = [
        ["one", "Split:One"],
        ["two", "Split:Vertical Two"],
        ["two, narrow left", "Split:Vertical Two"],
        ["two, narrow right", "Split:Vertical Two"],
        ["three", "Split:Vertical Three"],
        ["preview", "Split:Preview"]
    ];
    await page.setViewportSize({ width: 1280, height: 720 });
    for (const [name, split] of layouts) {
        if (name === "preview") {
            // The other splits may have left an empty document in front
            await command(page, "Split:One");
            await gotoFile(page, "/a.md");
        }
        await command(page, split!);
        if (name === "preview") {
            await expect(page.frameLocator("#preview").locator("h1")).toBeVisible({ timeout: 15_000 });
        }
        for (const [width, height] of [[1280, 720], [707, 642], [360, 640], [1001, 431]]) {
            await page.setViewportSize({ width: width!, height: height! });
            await expectFilled(page, `${name} at ${width}x${height}`, dark);
        }
    }
}

for (const menus of [true, false]) {
    const bar = menus ? "with the menu bar" : "without the menu bar";

    test(`a dark theme fills the window ${bar}`, async ({ page }) => {
        test.slow();
        await open(page, { menus });
        await expectFilledThroughout(page, DARK);
    });

    test(`a light theme fills the window ${bar}`, async ({ page }) => {
        test.slow();
        await open(page, { menus, editorTheme: "chrome", windowTheme: "zed_light" });
        await expectFilledThroughout(page, LIGHT);
    });
}

test("every shipped editor theme fills the window", async ({ page }) => {
    test.slow();
    await open(page);
    await command(page, "Split:Vertical Two");
    await page.setViewportSize({ width: 707, height: 500 });
    for (const [name, theme] of Object.entries(THEMES)) {
        for (const windowTheme of ["zed_dark", "zed_light"]) {
            await configure(page, { editorTheme: name, windowTheme });
            await expectFilled(page, `${name} with ${windowTheme}`, { editor: theme.dark, window: windowTheme === "zed_dark" });
        }
    }
});

for (const nativeScrollBars of [false, true]) {
    test(`a tree that scrolls has a dark scroll bar (${nativeScrollBars ? "the system's" : "the editor's"} scroll bars)`, async ({ page }) => {
        await openProject(page, "scratch:");
        for (let i = 0; i < 60; i++) {
            await writeFile(page, "fs", `/file-${i}-with-a-name-that-is-longer-than-the-tree-is-wide-${"x".repeat(30)}.txt`, "");
        }
        await page.reload();
        await waitForProject(page);
        await gotoFile(page, "/a.md");
        await configure(page, { nativeScrollBars });
        await page.setViewportSize({ width: 707, height: 500 });
        await expectFilled(page, "a long list", DARK);
        // The system's scroll bars are told to be dark
        if (nativeScrollBars) {
            const scheme = await page.evaluate(() => [".tree ul.dynatree-container", ".ace_scrollbar"]
                .map((selector) => getComputedStyle(document.querySelector(selector)!).colorScheme));
            expect(scheme).toEqual(["dark", "dark"]);
        }
    });
}

test("the tree still opens a file after the change of its scrolling", async ({ page }) => {
    await open(page);
    await runCommand(page, "Navigate:File Tree");
    await expect(page.locator("#file-tree a.dynatree-title").first()).toBeFocused();
});
