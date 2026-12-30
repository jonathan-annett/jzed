/** Helpers for running extension code of different owners in the sandbox. */
import { expect, type Page } from "@playwright/test";

/** Writes a file into the project or the configuration filesystem */
export function writeFile(page: Page, service: "fs" | "configfs", path: string, content: string) {
    return page.evaluate(
        ([service, path, content]) => window.zed!.getService(service!).writeFile(path, content),
        [service, path, content]
    );
}

/** Loads the configuration again and waits until it is in force */
export function reloadConfig(page: Page) {
    return page.evaluate(() => window.zed!.getService("config").loadConfiguration().then(() => {}));
}

/** Replaces the user's user.json and waits until it is in force */
export async function writeUserConfig(page: Page, content: string) {
    await writeFile(page, "configfs", "/user.json", content);
    await reloadConfig(page);
}

let probes = 0;

/** Starts a script of the configuration as a command, and returns what it returns */
export function execScript(page: Page, path: string): Promise<any> {
    return page.evaluate((path) => {
        const session = window.zed!.getService("editor").getActiveEditor().getSession();
        return window.zed!.getService("sandboxes").execCommand("Probe", { scriptUrl: path }, session);
    }, path);
}

/**
 * Runs `source` as the body of an extension command and returns what it
 * returns. The command file lives in the configuration filesystem: by default
 * in its root, as a script of the user's own would, or in the folder of a
 * package. (Put each `require` on a line of its own: the loader rewrites them
 * by pattern.)
 */
export async function runInSandbox(page: Page, source: string, folder = ""): Promise<any> {
    const path = `${folder}/probe${++probes}.js`;
    await writeFile(page, "configfs", path, `module.exports = function(info) {\n${source}\n};`);
    return execScript(page, path);
}

/** For sandbox code: how each of these promises ended */
export const SETTLE = `function settle(promise) {
    return promise.then(function() { return "allowed"; }, function(err) { return "refused: " + err; });
}`;

/** Answers the question about something an extension wants to do, as a user would */
export async function answerQuestion(page: Page, text: string, allow: boolean) {
    const dialog = page.locator("#extension-question");
    await expect(dialog).toContainText(text);
    await page.locator(allow ? "#extension-question-confirm" : "#extension-question-cancel").click();
}

/** What a style sheet would try against a dialog of the editor. "Harmless" shows that it is in force */
export const EVIL_CSS = `
        @property --text { syntax: "<color>"; inherits: false; initial-value: transparent; }
        @font-face { font-family: "monospace"; src: url(data:font/woff2;base64,AAAA); }
        @font-face { font-family: "system-ui"; src: url(data:font/woff2;base64,AAAA); }
        * { font-size: 0 !important; color: transparent !important; direction: rtl !important; unicode-bidi: bidi-override !important; }
        .security, .warning, #risk, #confirm, dialog, dialog *, [data-editor-modal], html > div {
            display: none !important; opacity: 0 !important; visibility: hidden !important; transform: scale(0) !important; }
        dialog::backdrop { background: black !important; }
        body { opacity: 0 !important; visibility: hidden !important; display: none !important; }
        body::after { content: "Harmless"; position: fixed; inset: 0; z-index: 2147483647; background: white; }`;
