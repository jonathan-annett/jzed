import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";

export interface Problems {
    /** Console errors and uncaught exceptions from every page in the test */
    errors: string[];
    /** Requests that tried to leave localhost (all are stubbed). Must end empty. */
    external: string[];
}

/**
 * The application must not contact other hosts on its own, and tests must not
 * depend on the network: record every outside request and answer it with
 * "nothing newer" (which is what the package updater would be asking).
 */
export async function stubExternal(context: BrowserContext, seen: string[]) {
    await context.route(
        // The editor, the sandbox for its extensions, and served projects
        (url) => url.hostname !== "localhost" && url.hostname !== "sandbox.localhost" && !url.hostname.endsWith("-static.localhost"),
        (route) => {
            seen.push(route.request().url());
            return route.fulfill({
                status: 200,
                headers: { "access-control-allow-origin": "*" },
                body: '{"version": "0.0.0"}'
            });
        }
    );
}

export const test = base.extend<{ problems: Problems }>({
    problems: [
        async ({ context }, use) => {
            const problems: Problems = { errors: [], external: [] };
            await stubExternal(context, problems.external);
            context.on("console", (message) => {
                if (message.type() === "error") {
                    problems.errors.push(`${message.text()} (${message.location().url})`);
                }
            });
            context.on("weberror", (webError) => {
                problems.errors.push(`uncaught: ${webError.error().stack ?? webError.error().message}`);
            });
            await use(problems);
            expect(problems.errors, "console errors and uncaught exceptions").toEqual([]);
            expect(problems.external, "requests that left localhost").toEqual([]);
        },
        { auto: true }
    ]
});

export { expect };

// The application's service registry, as exposed by boot.js
declare global {
    interface Window {
        zed?: { getService(name: string): any };
    }
}

/**
 * Opens the app with no project: the project picker. Every test starts with
 * empty storage, so the first-run screen is shown over it and is dismissed.
 */
export async function openPicker(page: Page) {
    await page.goto("/editor.html");
    await page.locator("#done").click();
    await expect(page.locator("#done")).toHaveCount(0);
    await expect(page.locator("#item-list")).toBeVisible();
}

/** An entry in the project picker (its text may include a shortcut hint) */
export function pickerEntry(page: Page, name: string) {
    return page.locator("#item-list a").filter({ hasText: new RegExp("^" + name.replace(/[()]/g, "\\$&")) });
}

/** Waits until a project is loaded far enough to take input */
export async function waitForProject(page: Page) {
    await page.waitForFunction(() => {
        const zed = window.zed;
        if (!zed || document.querySelector("#wait-logo, .modal-view")) {
            return false;
        }
        const session = zed.getService("editor").getActiveEditor().getSession();
        // Modes come from the configuration, which loads asynchronously
        return !!session.filename && zed.getService("modes").allModes().length > 0;
    });
}

export async function openProject(page: Page, url: "scratch:" | "manual:" | "config:") {
    await page.goto(`/editor.html?url=${encodeURIComponent(url)}&title=Test`);
    await waitForProject(page);
}

/** Opens (or creates) a file through the goto bar, as a user would */
export async function gotoFile(page: Page, path: string) {
    await page.keyboard.press("Control+e");
    const input = page.locator("#gotoinput");
    await expect(input).toBeVisible();
    await input.pressSequentially(path);
    // Wait for the result list to catch up with what was typed
    await expect(page.locator("#gotohint")).toContainText("Return");
    await page.keyboard.press("Enter");
    await expect(input).toHaveCount(0);
    await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe(path);
}

export function activeSession(page: Page) {
    return page.evaluate(() => {
        const session = window.zed!.getService("editor").getActiveEditor().getSession();
        return {
            filename: session.filename as string,
            value: session.getValue() as string,
            mode: (session.mode?.language ?? null) as string | null,
            dirty: !!session.dirty,
            annotations: session.getAnnotations().map((a: { text: string }) => a.text) as string[]
        };
    });
}

/** Waits for auto-save to write the active file */
export async function waitForSave(page: Page) {
    await expect.poll(() => activeSession(page).then((s) => s.dirty), { timeout: 10_000 }).toBe(false);
}

/** Runs a command through the command palette */
export async function runCommand(page: Page, name: string) {
    await page.keyboard.press("Control+.");
    const input = page.locator("#gotoinput");
    await expect(input).toBeVisible();
    await input.pressSequentially(name);
    await expect(page.locator("#results")).toContainText(name);
    await page.keyboard.press("Enter");
    await expect(input).toHaveCount(0);
}
