/**
 * The preview pane follows the editor theme for generated previews (Markdown),
 * and leaves a page the user wrote as a browser would show it.
 */
import type { Page } from "@playwright/test";
import { contrast, MIN_CONTRAST, parseColor, type Rgb } from "../app/js/lib/preview_colors.ts";
import { reloadConfig, writeFile } from "./extension";
import { expect, gotoFile, openProject, runCommand, test } from "./fixtures";

const MARKDOWN = `# Heading

Text with a [link](https://example.org/) and \`inline code\`.

> Quoted words

    a code block

<table border="1"><tr><th>Head</th></tr><tr><td>Cell</td></tr></table>

<table class="table table-striped"><tbody><tr><td>Striped</td></tr></tbody></table>
`;

const frame = (page: Page) => page.frameLocator("#preview");

async function preview(page: Page, path: string, text: string) {
    await openProject(page, "scratch:");
    await gotoFile(page, path);
    await page.keyboard.insertText(text);
    await runCommand(page, "Split:Preview");
    await expect(frame(page).locator("h1")).toBeVisible({ timeout: 15_000 });
}

/** The colours the preview is drawn with, and those of the editor. */
function colors(page: Page) {
    return frame(page).locator("body").evaluate((body) => {
        const of = (selector: string, property = "color") =>
            getComputedStyle(body.querySelector(selector) ?? body).getPropertyValue(property);
        return {
            background: getComputedStyle(body).backgroundColor,
            text: of("p"),
            link: of("a"),
            code: of("p code"),
            codeBackground: of("p code", "background-color"),
            block: of("pre code"),
            blockBackground: of("pre", "background-color"),
            blockBorder: of("pre", "border-top-color"),
            quote: of("blockquote p"),
            quoteBorder: of("blockquote", "border-left-color"),
            cellBorder: of("td", "border-top-color"),
            headBorder: of("th", "border-top-color"),
            stripe: of(".table td", "background-color"),
            scheme: getComputedStyle(document.documentElement).colorScheme
        };
    });
}

const editorColors = (page: Page) => page.evaluate(() => {
    const style = getComputedStyle(document.body);
    return { background: style.backgroundColor, text: style.color };
});

const rgb = (value: string): Rgb => parseColor(value, [255, 255, 255]);

/** WCAG contrast of everything that is read, against what is behind it. */
function expectReadable(c: Awaited<ReturnType<typeof colors>>, theme: string) {
    for (const [what, color, background] of [
        ["text", c.text, c.background], ["link", c.link, c.background], ["quote", c.quote, c.background],
        ["code", c.code, c.codeBackground], ["code block", c.block, c.blockBackground],
        ["striped cell", c.text, c.stripe]
    ] as const) {
        expect(contrast(rgb(color), rgb(background)), `${what} in ${theme}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
}

/** Sets the theme and waits for the page to have it. */
async function setTheme(page: Page, theme: string) {
    await page.evaluate((theme) => window.zed!.getService("config").setPreference("editorTheme", theme), theme);
}

/** Resolves once the preview's background is the editor's. */
async function followed(page: Page, background: string) {
    await expect.poll(() => editorColors(page).then((c) => c.background)).toBe(background);
    await expect(frame(page).locator("body")).toHaveCSS("background-color", background);
}

test("a markdown preview has the colours of a dark theme", async ({ page }) => {
    await preview(page, "/readme.md", MARKDOWN);
    const editor = await editorColors(page);
    expect(editor.background).toBe("rgb(51, 51, 51)");
    await followed(page, editor.background);
    const c = await colors(page);
    expect(c.text).toBe(editor.text);
    expect(c.scheme).toBe("dark");
    for (const light of ["rgb(255, 255, 255)", "rgb(245, 245, 245)", "rgb(249, 242, 244)", "rgb(249, 249, 249)"]) {
        expect([c.background, c.codeBackground, c.blockBackground, c.stripe]).not.toContain(light);
    }
    expect(c.cellBorder).toBe(c.blockBorder);
    expect(c.headBorder).toBe(c.blockBorder);
    expect(c.quoteBorder).toBe(c.blockBorder);
    expectReadable(c, "zed_dark");
});

test("a markdown preview has the colours of a light theme", async ({ page }) => {
    await preview(page, "/readme.md", MARKDOWN);
    await setTheme(page, "solarized_light");
    await followed(page, "rgb(253, 246, 227)");
    const c = await colors(page);
    expect(c.scheme).toBe("light");
    expectReadable(c, "solarized_light");
});

test("the preview changes with the theme in Preferences, without loading again", async ({ page }) => {
    await preview(page, "/readme.md", MARKDOWN);
    const dark = "rgb(51, 51, 51)";
    await followed(page, dark);
    await frame(page).locator("body").evaluate(() => { (window as any).loadedOnce = true; });

    await page.keyboard.press("Control+,");
    const dialog = page.locator("dialog");
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("editor theme");
    await page.keyboard.press("Enter");
    // Shown while it is only looked at
    await page.keyboard.type("Solarized Light");
    await followed(page, "rgb(253, 246, 227)");
    // Given up: back to the theme that is set
    await page.keyboard.press("Escape");
    await followed(page, dark);
    // Chosen
    await page.keyboard.press("Enter");
    await page.keyboard.type("Solarized Light");
    await page.keyboard.press("Enter");
    await followed(page, "rgb(253, 246, 227)");
    expect(await frame(page).locator("body").evaluate(() => (window as any).loadedOnce)).toBe(true);
    await expect(frame(page).locator("h1")).toHaveText("Heading");
});

test("styles in a markdown document are kept", async ({ page }) => {
    await preview(page, "/readme.md", `# Heading

<style>body { background: rgb(1, 2, 3); } a { color: rgb(4, 5, 6); } blockquote { border-color: rgb(7, 8, 9); }</style>

A [link](https://example.org/) <span style="color: rgb(10, 11, 12)">own</span>

> quote
`);
    const body = frame(page).locator("body");
    await expect(body).toHaveCSS("background-color", "rgb(1, 2, 3)");
    await expect(body.locator("a")).toHaveCSS("color", "rgb(4, 5, 6)");
    await expect(body.locator("blockquote")).toHaveCSS("border-left-color", "rgb(7, 8, 9)");
    await expect(body.locator("span")).toHaveCSS("color", "rgb(10, 11, 12)");
});

test("an HTML page of the user's is not recoloured, also after a markdown preview", async ({ page }) => {
    await preview(page, "/readme.md", MARKDOWN);
    await followed(page, "rgb(51, 51, 51)");
    await gotoFile(page, "/page.html");
    await page.keyboard.insertText(`<h1>Page</h1><p>Plain <a href="https://example.org/">link</a></p>`);
    const body = frame(page).locator("body");
    await expect(body.locator("h1")).toHaveText("Page", { timeout: 15_000 });
    const plain = async () => {
        await expect(body).toHaveCSS("background-color", "rgb(255, 255, 255)");
        await expect(body).toHaveCSS("color", "rgb(51, 51, 51)");
        await expect(body.locator("a")).toHaveCSS("color", "rgb(66, 139, 202)");
    };
    await plain();
    await setTheme(page, "monokai");
    await expect.poll(() => editorColors(page).then((c) => c.background)).toBe("rgb(39, 40, 34)");
    await page.waitForTimeout(500);
    await plain();
});

test("links and code are readable in every shipped theme", async ({ page }) => {
    test.setTimeout(180_000);
    await preview(page, "/readme.md", MARKDOWN);
    const themes = await page.evaluate(() => Object.keys(window.zed!.getService("config").getEditorThemes()));
    expect(themes.length).toBe(34);
    for (const theme of themes) {
        // As the preferences dialog shows one: resolves when its style sheet is in place
        await page.evaluate((theme) => window.zed!.getService("theme").previewEditorTheme(theme), theme);
        const editor = await editorColors(page);
        await followed(page, editor.background);
        await expect.poll(() => colors(page).then((c) => c.scheme)).toMatch(/dark|light/);
        expectReadable(await colors(page), theme);
    }
});

/*
 * The same, with requests for themes overtaking each other. Reads of the files
 * of a theme are held back, to choose the order in which they end.
 */

/**
 * From now on, reads of `path` wait until it is released; each gets `content`,
 * if given. A release is for good: the theme may be asked for again meanwhile
 * (by the watcher, for one), and that read must not be left waiting.
 */
function hold(page: Page, path: string, content?: string) {
    return page.evaluate(([path, content]) => {
        const configfs = window.zed!.getService("configfs") as any;
        const releases = ((window as any).releases ??= {}) as Record<string, () => void>;
        const released = new Promise<void>((resolve) => (releases[path!] = resolve));
        const read = configfs.readFile;
        let calls = 0;
        configfs.readFile = (asked: string, ...rest: unknown[]) => {
            // Only the first read of a path given a content is held
            if (asked !== path || (content !== undefined && calls++)) {
                return read(asked, ...rest);
            }
            return released.then(() => content ?? read(asked, ...rest));
        };
    }, [path, content] as const);
}

const release = (page: Page, path: string) =>
    page.evaluate((path) => (window as any).releases[path](), path);

/** The class of the theme that is on the body and the one its style sheet is for. */
const shownTheme = (page: Page) => page.evaluate(() => ({
    cssClass: document.body.className.split(/\s+/)[0],
    sheet: /\.(ace-[\w-]+)/.exec(document.getElementById("editor-theme-css")!.textContent!)?.[1]
}));

// (Playwright's text matchers do not look into style elements)
const sheet = (page: Page, id: string) => page.evaluate((id) => document.getElementById(id)!.textContent, id);

const themeFile = (name: string) => `/default/editor_theme/${name}.css`;

/** Asks for a theme without waiting for it. */
const ask = (page: Page, key: string, theme: string | null) => page.evaluate(([key, theme]) => {
    const asked = ((window as any).asked ??= {}) as Record<string, boolean>;
    asked[key!] = false;
    void window.zed!.getService("theme").previewEditorTheme(theme).then(() => (asked[key!] = true));
}, [key, theme] as const);
const answered = (page: Page) => page.evaluate(() => (window as any).asked as Record<string, boolean>);

test("the theme asked for last wins, and is what every request waits for", async ({ page }) => {
    await preview(page, "/readme.md", MARKDOWN);
    await hold(page, themeFile("monokai"));
    await hold(page, themeFile("solarized_light"));

    // The first ends after the second
    await ask(page, "first", "monokai");
    await ask(page, "second", "github");
    await followed(page, "rgb(255, 255, 255)");
    await release(page, themeFile("monokai"));
    await expect.poll(() => answered(page)).toEqual({ first: true, second: true });
    expect(await shownTheme(page)).toEqual({ cssClass: "ace-github", sheet: "ace-github" });

    // The first ends before the second: it is not done until the second is shown
    await hold(page, themeFile("cobalt"));
    await ask(page, "first", "cobalt");
    await ask(page, "second", "solarized_light");
    await release(page, themeFile("cobalt"));
    // Longer than the watcher's two seconds: it asks for the theme once more
    await page.waitForTimeout(2500);
    expect(await answered(page)).toEqual({ first: false, second: false });
    expect(await shownTheme(page)).toEqual({ cssClass: "ace-github", sheet: "ace-github" });
    await release(page, themeFile("solarized_light"));
    await expect.poll(() => answered(page)).toEqual({ first: true, second: true });
    expect(await shownTheme(page)).toEqual({ cssClass: "ace-solarized-light", sheet: "ace-solarized-light" });
    await followed(page, "rgb(253, 246, 227)");
});

// The watcher, which looks every two seconds, says the same of a file it has not
// seen read yet. That reload put the saved theme's sheet under the shown class
test("a theme file that changes while its theme is only looked at is the one reloaded", async ({ page }) => {
    await preview(page, "/readme.md", MARKDOWN);
    await page.evaluate(() => window.zed!.getService("theme").previewEditorTheme("solarized_light"));
    await followed(page, "rgb(253, 246, 227)");
    await writeFile(page, "configfs", themeFile("solarized_light"),
        ".ace-solarized-light { background-color: rgb(1, 2, 3); color: rgb(250, 250, 250); }");
    await followed(page, "rgb(1, 2, 3)");
    expect(await shownTheme(page)).toEqual({ cssClass: "ace-solarized-light", sheet: "ace-solarized-light" });

    const file = "/default/window_theme/zed_light.css";
    await page.evaluate(() => window.zed!.getService("theme").previewWindowTheme("zed_light"));
    await writeFile(page, "configfs", file, "#titlebar { color: rgb(4, 5, 6); } /* edited */");
    await expect.poll(() => sheet(page, "window-theme-css")).toContain("edited");
});

test("an older user style sheet that is read late does not replace a newer one", async ({ page }) => {
    await openProject(page, "scratch:");
    await writeFile(page, "configfs", "/user.css", "/* newer */");
    await reloadConfig(page);
    await expect.poll(() => sheet(page, "user-css")).toContain("newer");
    await hold(page, "/user.css", "/* older */");
    await reloadConfig(page);
    await reloadConfig(page);
    await release(page, "/user.css");
    await page.waitForTimeout(500);
    expect(await sheet(page, "user-css")).toContain("newer");
});

test("a theme chosen while the preview is still loading is the one it gets", async ({ page }) => {
    let serve = () => {};
    const served = new Promise<void>((resolve) => (serve = resolve));
    let requested = false;
    await page.route("**/sandbox/preview.html", async (route) => {
        requested = true;
        await served;
        await route.fallback();
    });
    await openProject(page, "scratch:");
    await gotoFile(page, "/readme.md");
    await page.keyboard.insertText(MARKDOWN);
    await runCommand(page, "Split:Preview");
    await expect.poll(() => requested).toBe(true);
    await setTheme(page, "solarized_light");
    await expect.poll(() => editorColors(page).then((c) => c.background)).toBe("rgb(253, 246, 227)");
    serve();
    await expect(frame(page).locator("h1")).toBeVisible({ timeout: 15_000 });
    await followed(page, "rgb(253, 246, 227)");
});
