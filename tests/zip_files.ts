/**
 * Helpers for tests of zip and other browser projects. The browser's file dialogs cannot be
 * automated: they are taken away, so that the editor uses a file input, or
 * replaced by ones that return files of the private storage.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { zipBytes, type RawEntry } from "../unit/support/zip_bytes.ts";
import { expect, gotoFile, openPicker, pickerEntry, waitForProject, waitForSave } from "./fixtures";

export const SITE: RawEntry[] = [
    { name: "index.html", data: "<!doctype html><link rel=icon href=data:,><title>From a zip</title><script src=js/a.js></script>" },
    { name: "js/a.js", data: "document.title += '!';" },
    { name: "notes.txt", data: "one\n" }
];

export const dialog = (page: Page) => page.locator("dialog");
export const press = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true }).click();
export const indicator = (page: Page) => page.locator("#zip-status button");
export const notices = (page: Page) => page.locator("#data-notices");

/** Call before the first page load */
export const withoutFilePicker = (page: Page | BrowserContext) => page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
});

export const upload = (entries: RawEntry[], name = "site.zip"): { name: string; mimeType: string; buffer: Buffer } => ({ name, mimeType: "application/zip", buffer: Buffer.from(zipBytes(entries)) });

/** Presses what opens the file dialog, and answers it */
export async function choose(page: Page, how: () => Promise<unknown>, file: ReturnType<typeof upload>) {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), how()]);
    await chooser.setFiles(file);
}

export const fromPicker = (page: Page, file: ReturnType<typeof upload>) => choose(page, () => pickerEntry(page, "Zip File").click(), file);

export async function drop(page: Page, files: ReturnType<typeof upload>[]) {
    await page.evaluate((files) => {
        const data = new DataTransfer();
        for (const { name, bytes } of files) {
            data.items.add(new File([new Uint8Array(bytes)], name));
        }
        document.body.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    }, files.map(({ name, buffer }) => ({ name, bytes: [...buffer] })));
}

/** On the project that opens: reads the notice, and acknowledges it */
export async function acknowledge(page: Page) {
    await expect(page).toHaveURL(/url=browser%3A/);
    await expect(dialog(page)).toContainText("Where the files of this zip project are");
    await press(page, "I understand");
    await expect(dialog(page)).toHaveCount(0);
    await waitForProject(page);
}

export async function openSiteZip(page: Page) {
    await withoutFilePicker(page);
    await openPicker(page);
    await fromPicker(page, upload(SITE));
    await acknowledge(page);
}

/** The names of all files in the private storage, and what else is kept about zip projects. Creates nothing */
export const kept = (page: Page) => page.evaluate(async () => {
    const found: string[] = [];
    async function look(folder: any, prefix: string) {
        for await (const entry of folder.values()) {
            entry.kind === "directory" ? await look(entry, prefix + entry.name + "/") : found.push(prefix + entry.name);
        }
    }
    await look(await navigator.storage.getDirectory(), "");
    return {
        files: found.sort(),
        keys: Object.keys(localStorage).filter((key) => /zip|browser:/i.test(key + localStorage.getItem(key))).sort()
    };
});
export const NOTHING = { files: [], keys: [] };
export const projectId = (page: Page) => new URL(page.url()).searchParams.get("url")!.split(":")[1]!;

export async function edit(page: Page, path: string, text: string) {
    await gotoFile(page, path);
    await page.evaluate((text) => window.zed!.getService("editor").getActiveEditor().getSession().setValue(text), text);
    await waitForSave(page);
}
