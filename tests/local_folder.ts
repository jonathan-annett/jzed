/**
 * Helpers for tests of `local:` projects. The native folder picker cannot be
 * automated, so the page's `showDirectoryPicker` is replaced, from outside the
 * application, with one that returns a directory of the Origin Private File
 * System. The application has no test hook for this.
 */
import type { Page } from "@playwright/test";
import { expect, openPicker, pickerEntry, waitForProject } from "./fixtures";

/**
 * Installs the stand-ins; call before the first page load. Permission answers
 * come from localStorage: `testPermission` is what queryPermission says, and
 * `testGrant` what requestPermission then turns it into.
 */
export async function stubPicker(page: Page) {
    await page.addInitScript(() => {
        window.showDirectoryPicker = async () => {
            const root = await navigator.storage.getDirectory();
            return root.getDirectoryHandle(localStorage.testPick || "project", { create: true });
        };
        const proto = FileSystemHandle.prototype as any;
        const query = proto.queryPermission;
        proto.queryPermission = function (this: FileSystemHandle, descriptor: unknown) {
            return localStorage.testPermission ? Promise.resolve(localStorage.testPermission) : query.call(this, descriptor);
        };
        proto.requestPermission = function () {
            // The browser only shows the question after a click or key press
            localStorage.testRequests = (localStorage.testRequests || "") + (navigator.userActivation.isActive ? "gesture;" : "none;");
            if (localStorage.testGrant === "granted") {
                delete localStorage.testPermission;
                return Promise.resolve("granted");
            }
            return Promise.resolve("denied");
        };
    });
}

/** Creates or replaces a file, as another program would */
export function write(page: Page, path: string, content: string | number[], folder = "project") {
    return page.evaluate(
        async ([path, content, folder]) => {
            const parts = (path as string).split("/").filter(Boolean);
            const name = parts.pop()!;
            let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder as string, { create: true });
            for (const part of parts) {
                directory = await directory.getDirectoryHandle(part, { create: true });
            }
            const writable = await (await directory.getFileHandle(name, { create: true })).createWritable();
            await writable.write(typeof content === "string" ? content : new Uint8Array(content as number[]));
            await writable.close();
        },
        [path, content, folder] as const
    );
}

/** The text of a file, or null if there is none */
export function read(page: Page, path: string, folder = "project") {
    return page.evaluate(
        async ([path, folder]) => {
            const parts = path!.split("/").filter(Boolean);
            const name = parts.pop()!;
            // The editor replaces a file as a whole when it saves. A `File` that was got just
            // before that can no longer be read (NotReadableError): the file is then got again.
            // Seen once on GitHub, 2026-12-29, where a test read while a save was going on
            for (let attempt = 0; ; attempt++) {
                try {
                    let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder!);
                    for (const part of parts) {
                        directory = await directory.getDirectoryHandle(part);
                    }
                    const file = await (await directory.getFileHandle(name)).getFile();
                    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await file.arrayBuffer());
                } catch (error) {
                    if ((error as Error).name === "NotFoundError") {
                        return null;
                    }
                    if ((error as Error).name !== "NotReadableError" || attempt >= 5) {
                        throw error;
                    }
                    await new Promise((resolve) => setTimeout(resolve, 20));
                }
            }
        },
        [path, folder]
    );
}

/** From the picker: fills a folder and opens it through "Local Folder" */
export async function openFolder(page: Page, files: Record<string, string> = {}) {
    await stubPicker(page);
    await openPicker(page);
    for (const [path, content] of Object.entries(files)) {
        await write(page, path, content);
    }
    await pickerEntry(page, "Local Folder").click();
    await expect(page).toHaveURL(/url=local%3A/);
    await waitForProject(page);
}

/** The files the editor lists */
export function fileList(page: Page): Promise<string[]> {
    return page.evaluate(() =>
        (window.zed!.getService("goto").getFileCache() as string[]).filter((path) => !path.startsWith("zed::")).sort()
    );
}
