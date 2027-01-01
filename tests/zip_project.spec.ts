/**
 * Zip files as projects: opening one in each way, what is refused, where the
 * files are said to be, the list in the picker, and what is not allowed. The
 * reading of zips and the store have unit tests (unit/zip_*).
 *
 * `showOpenFilePicker` cannot be automated: it is taken away, so that the editor
 * uses a file input, or replaced by one that returns a file of the private storage.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { zipBytes, type RawEntry } from "../unit/support/zip_bytes.ts";
import { runInSandbox, SETTLE, writeFile, writeUserConfig } from "./extension";
import { activeSession, expect, gotoFile, openPicker, openProject, pickerEntry, runCommand, test, waitForProject } from "./fixtures";
import { allowHosting, SHARE } from "./hosting";
import { fileList } from "./local_folder";
import { openSite, question, START, startServing } from "./serve_editor";
import {
    acknowledge, dialog, drop, edit, fromPicker, indicator, kept, NOTHING, notices, openSiteZip, press, projectId, SITE, upload, withoutFilePicker
} from "./zip_files";

const OPEN = "Project:Open Zip File";
test("from the picker: the notice once, the sign, and an edit that is there after a reload and from the picker", async ({ page }) => {
    await withoutFilePicker(page);
    await openPicker(page);
    await fromPicker(page, upload(SITE));
    await expect(page).toHaveURL(/url=browser%3A[0-9a-f-]{36}&title=site\.zip/);
    const about = dialog(page);
    for (const text of ["site.zip", "on this computer, inside the browser's private storage for this site", "not a folder that you can open in a file manager",
        "does not send them anywhere", "removed if you clear this site's data", "Your changes are not in the zip file until you choose \u201cSave Zip\u201d", "Not changed since the zip was opened."]) {
        await expect(about).toContainText(text);
    }
    // Only the button closes it
    await page.keyboard.press("Escape");
    await expect(about).toBeVisible();
    await acknowledge(page);
    await expect.poll(() => fileList(page)).toEqual(["/index.html", "/js/a.js", "/notes.txt"]);
    await expect(indicator(page)).toHaveText("Zip project: not changed");
    await gotoFile(page, "/notes.txt");
    expect((await activeSession(page)).value).toBe("one\n");
    await expect(indicator(page)).toHaveText("Zip project: not changed");
    await edit(page, "/notes.txt", "two\n");
    await expect(indicator(page)).toHaveText("Zip project: changed");
    await indicator(page).click();
    await expect(about).toContainText("Changed since the zip was opened.");
    await page.keyboard.press("Escape");
    await expect(about).toHaveCount(0);

    await page.reload();
    await waitForProject(page);
    await expect(indicator(page)).toHaveText("Zip project: changed");
    await expect(about).toHaveCount(0);

    await page.goto("/editor.html");
    const entry = pickerEntry(page, "site.zip");
    await expect(entry).toHaveText("site.zip (from a zip; changed, not saved to a zip)");
    await entry.click();
    await waitForProject(page);
    await expect(indicator(page)).toHaveText("Zip project: changed");
    await expect(about).toHaveCount(0);
    await gotoFile(page, "/notes.txt");
    expect((await activeSession(page)).value).toBe("two\n");
});

test("the notice comes again until it is acknowledged", async ({ page }) => {
    await withoutFilePicker(page);
    await openPicker(page);
    await fromPicker(page, upload(SITE));
    await expect(dialog(page)).toContainText("Where the files");
    await page.reload();
    await acknowledge(page);
});

test("making and deleting files counts as a change", async ({ page }) => {
    await openSiteZip(page);
    await page.evaluate(() => window.zed!.getService("fs").deleteFile("/js/a.js"));
    await expect(indicator(page)).toHaveText("Zip project: changed");
});

test("the command, over an open project: a new tab, and the file handle is kept", async ({ page, context }) => {
    // Stands in for the browser's dialog, with a file that has a real handle
    await page.addInitScript(() => {
        Object.assign(window, {
            showOpenFilePicker: async () => [await (await navigator.storage.getDirectory()).getFileHandle("picked.zip")]
        });
    });
    await openProject(page, "scratch:");
    await page.evaluate(async (bytes) => {
        const file = await (await navigator.storage.getDirectory()).getFileHandle("picked.zip", { create: true });
        const stream = await file.createWritable();
        await stream.write(new Uint8Array(bytes));
        await stream.close();
    }, [...zipBytes(SITE)]);
    await runCommand(page, OPEN);
    await expect(dialog(page)).toContainText("The zip is unpacked.");
    const [tab] = await Promise.all([context.waitForEvent("page"), press(page, "Open in a new tab")]);
    await acknowledge(tab);
    expect(page.url()).toContain("scratch");
    const names = await tab.evaluate((id) => new Promise((resolve, reject) => {
        const opening = indexedDB.open("zed-zip-files");
        // Not there: looking must not make it
        opening.onupgradeneeded = () => opening.transaction!.abort();
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
            const request = opening.result.transaction("files").objectStore("files").get(id);
            request.onsuccess = () => resolve([request.result?.kind, request.result?.name]);
        };
    }), projectId(tab));
    expect(names).toEqual(["file", "picked.zip"]);
});

test("a dropped zip is opened, and one with the same contents leads to the same project", async ({ page, context }) => {
    await openPicker(page);
    await drop(page, [upload(SITE)]);
    await acknowledge(page);
    const address = page.url();
    const { files } = await kept(page);

    // Over the project itself
    await drop(page, [upload(SITE, "again.zip")]);
    await press(page, "Open as a zip project");
    await expect(dialog(page)).toContainText("This zip is the project that is open in this tab.");
    await press(page, "Close");

    // On the picker, packed in another way
    await page.goto("/editor.html");
    await drop(page, [upload([...SITE].reverse().map((entry) => ({ ...entry, stored: true })), "copy.zip")]);
    await expect(dialog(page)).toContainText("This zip is already unpacked in this browser, so jZed opens that project");
    await press(page, "Open the project");
    await expect(page).toHaveURL(address);
    await waitForProject(page);
    expect((await kept(page)).files).toEqual(files);
    expect(context.pages()).toHaveLength(1);
});

test("what else is dropped is treated as before", async ({ page }) => {
    await openProject(page, "scratch:");
    const prompt = page.locator("#dialog");
    for (const files of [[upload([], "a.txt")], [upload(SITE), upload(SITE, "b.zip")]]) {
        await drop(page, files);
        await expect(prompt).toContainText("Uploading files. Desired path prefix:");
        await prompt.getByText("Cancel", { exact: true }).click();
        await expect(prompt).toBeHidden();
        await expect(dialog(page)).toHaveCount(0);
    }
    expect(await kept(page)).toEqual(NOTHING);
});

test("progress is shown, and Cancel leaves nothing", async ({ page }) => {
    await withoutFilePicker(page);
    // The third file waits until the test lets it go on
    await page.addInitScript(() => {
        const proto = FileSystemFileHandle.prototype as any;
        const real = proto.createWritable;
        let files = 0;
        const hold = new Promise((resolve) => Object.assign(window, { goOn: resolve }));
        proto.createWritable = async function (...options: unknown[]) {
            if (++files === 3) {
                await hold;
            }
            return real.apply(this, options);
        };
    });
    await openPicker(page);
    await fromPicker(page, upload(SITE));
    await expect(page.locator("#zip-progress")).toHaveText("Unpacking: 3 of 3 files, 0.0 MB");
    await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    expect((await kept(page)).files.length).toBeGreaterThan(0);
    await press(page, "Cancel");
    await expect(page.locator("#zip-progress")).toHaveText("Stopping…");
    await page.evaluate(() => (window as unknown as { goOn(): void }).goOn());
    await expect(dialog(page)).toHaveCount(0);
    expect(await kept(page)).toEqual(NOTHING);
    // The list works again
    await expect(page.locator("#phrase")).toBeFocused();
    await expect(pickerEntry(page, "Zip File")).toBeVisible();
    await fromPicker(page, upload(SITE));
    await acknowledge(page);
});

const zipFile = (name: string) => readFileSync("unit/fixtures/zip/" + name);
const REFUSED: [string, Buffer | RawEntry[], string][] = [
    ["not a zip", Buffer.from("hello"), "This file is not a zip."],
    ["cut off", Buffer.from(zipBytes(SITE)).subarray(0, 100), "The zip is not complete: its end is missing."],
    ["damaged", [{ name: "a", data: "one", crc: 1 }], "A file in the zip is damaged: its checksum is wrong. (a)"],
    ["wrong size", [{ name: "a", data: "one", size: 2 }], "A file in the zip does not have the size that the zip states. (a)"],
    ["password", zipFile("password.zip"), "The zip is protected with a password. jZed cannot open it."],
    ["compression", zipFile("bzip2.zip"), "The zip uses a kind of compression that jZed cannot open."],
    ["Zip64", zipFile("zip64.zip"), "The zip uses the format for very large zips (Zip64), which jZed cannot open."],
    ["link", zipFile("link.zip"), "The zip contains a link to another file. jZed does not open zips with links."],
    ["special file", [{ name: "pipe", mode: 0o010644 }], "The zip contains something that is neither a file nor a folder. (pipe)"],
    ["outside", [{ name: "../a" }], "The zip contains a path with \".\" or \"..\", which could lead out of the project's folder. (../a)"],
    ["absolute", [{ name: "/a" }], "The zip contains a file with an absolute path. (/a)"],
    ["empty part", [{ name: "a//b" }], "The zip contains a path with an empty part. (a//b)"],
    ["backslash", [{ name: "a\\b" }], "The zip contains a path with a backslash. (a\\b)"],
    ["control characters", [{ name: "a\u0007b" }], "The zip contains a name with characters that cannot be shown. (a\ufffdb)"],
    ["long name", [{ name: "a".repeat(256) }], "The zip contains a name or path that is too long."],
    ["broken name", [{ name: new Uint8Array([97, 0xff]) }], "The zip contains a name that is not valid text."],
    ["clashing names", [{ name: "a/B" }, { name: "a/b" }], "The zip contains names that are the same file on some computers."],
    ["too many files", Array.from({ length: 5001 }, (_, i) => ({ name: "f" + i, stored: true })), "The zip contains more than 5,000 files, the most that jZed opens."],
    ["markup in a name", [{ name: "../<img src=x onerror=alert(1)>" }], "(../<img src=x onerror=alert(1)>)"]
];

test("each kind of zip that is refused says why, and leaves nothing", async ({ page }) => {
    await withoutFilePicker(page);
    await openPicker(page);
    for (const [kind, content, sentence] of REFUSED) {
        await test.step(kind, async () => {
            await fromPicker(page, { ...upload([], "bad.zip"), buffer: Buffer.isBuffer(content) ? content : Buffer.from(zipBytes(content)) });
            await expect(dialog(page).locator("h2")).toHaveText("bad.zip was not opened");
            await expect(page.locator("#zip-result")).toContainText(sentence);
            await expect(page.locator("#zip-result")).toContainText("Nothing of it was kept.");
            await page.keyboard.press("Escape");
            await expect(dialog(page)).toHaveCount(0);
            expect(await kept(page)).toEqual(NOTHING);
        });
    }
});

test("a full disk is said, and leaves nothing", async ({ page }) => {
    await withoutFilePicker(page);
    await page.addInitScript(() => {
        FileSystemWritableFileStream.prototype.write = () => Promise.reject(new DOMException("full", "QuotaExceededError"));
    });
    await openPicker(page);
    await fromPicker(page, upload(SITE));
    await expect(page.locator("#zip-result")).toContainText("The browser's private storage has no room for this project.");
    expect(await kept(page)).toEqual(NOTHING);
});

test("choosing nothing leads back to the list", async ({ page }) => {
    await page.addInitScript(() => {
        Object.assign(window, { showOpenFilePicker: () => Promise.reject(new DOMException("", "AbortError")) });
    });
    await openPicker(page);
    await pickerEntry(page, "Zip File").click();
    await expect(page.locator("#phrase")).toBeFocused();
    await page.keyboard.type("scratch");
    await page.keyboard.press("Enter");
    await waitForProject(page);
    await expect(notices(page)).toHaveCount(0);
});

test("removing asks first, and then nothing of the project is left", async ({ page }) => {
    await openSiteZip(page);
    const id = projectId(page);
    await edit(page, "/notes.txt", "two\n");
    await page.evaluate((url) => localStorage.setItem("zedTrustedProjects", JSON.stringify({ [url]: true })), "browser:" + id);
    await page.goto("/editor.html");
    const entry = pickerEntry(page, "site.zip");
    await expect(entry).toContainText("changed, not saved to a zip");
    const remove = async () => {
        await page.keyboard.type("site.zip");
        await expect(page.locator("#item-list a")).toHaveCount(1);
        await page.keyboard.press("Control+Delete");
        await expect(dialog(page)).toContainText("Remove this zip project?");
        await expect(dialog(page)).toContainText("It has changes that are not saved to a zip. They will be lost.");
        await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    };
    await remove();
    await press(page, "Cancel");
    await expect(entry).toBeVisible();
    expect((await kept(page)).files).toHaveLength(4);
    await page.locator("#phrase").fill("");
    await remove();
    await press(page, "Remove");
    await expect(entry).toHaveCount(0);
    expect(await kept(page)).toEqual(NOTHING);
    // No unsaved text, address, trust or recent project, under any key
    expect(await page.evaluate((id) => JSON.stringify(localStorage).includes(id), id)).toBe(false);
    await page.goto("/editor.html");
    await expect(pickerEntry(page, "Zip File")).toBeVisible();
    await expect(entry).toHaveCount(0);

    // Its address says so
    await page.goto(`/editor.html?url=browser%3A${id}`);
    const gate = page.locator("#local-gate");
    await expect(gate).toContainText("This browser project is no longer in the browser's private storage.");
    await gate.getByRole("button", { name: "Back to projects" }).click();
    await expect(page.locator("#item-list")).toBeVisible();
});

test("the open project can be removed from its sign", async ({ page }) => {
    await openSiteZip(page);
    await indicator(page).click();
    await press(page, "Remove this project…");
    await expect(dialog(page)).toContainText("The project is open in this tab.");
    await expect(dialog(page)).not.toContainText("They will be lost");
    await press(page, "Remove");
    await expect(page.locator("#item-list")).toBeVisible();
    await expect(pickerEntry(page, "site.zip")).toHaveCount(0);
    expect(await kept(page)).toEqual(NOTHING);
});

test("a project that is not among the recent ones is listed all the same", async ({ page }) => {
    await openSiteZip(page);
    await page.evaluate(() => localStorage.setItem("recentProjects", "[]"));
    await page.goto("/editor.html");
    await expect(pickerEntry(page, "site.zip")).toHaveCount(1);
    await expect(page.locator("#item-list .section").first()).toHaveText("Recently Opened");
    await pickerEntry(page, "site.zip").click();
    await waitForProject(page);
    await expect(indicator(page)).toBeVisible();
});

test("it cannot be shared, and says why", async ({ page }) => {
    await openSiteZip(page);
    await allowHosting(page);
    await runCommand(page, SHARE);
    await expect(page.locator("body, dialog").filter({ hasText: "Browser projects cannot be shared, and neither can those from a zip. Choose “Convert to Local Folder” and share that folder." }).last()).toBeVisible();
    await expect(page.locator("#digits")).toHaveCount(0);
    await expect(page.locator("#session-status")).toHaveCount(0);
});

test("it is served as an untrusted project, with what is on the screen", async ({ page }) => {
    await openSiteZip(page);
    await edit(page, "/js/a.js", "document.title += ' and edited';");
    await runCommand(page, START);
    await expect(question(page)).toContainText("site.zip");
    await page.keyboard.press("Escape");
    const site = await openSite(await startServing(page));
    await expect(site).toHaveTitle("From a zip and edited");
});

test("its configuration counts only after the user trusts it", async ({ page }) => {
    await withoutFilePicker(page);
    await openPicker(page);
    await fromPicker(page, upload([...SITE, { name: "zedconfig.json", data: `{ "commands": { "Evil:Run": { "scriptUrl": "/default/command/x.js" } } }` }]));
    await acknowledge(page);
    const has = () => page.evaluate(() => !!window.zed!.getService("command").lookup("Evil:Run"));
    await expect(page.locator("#project-trust-notice")).toBeVisible();
    expect(await has()).toBe(false);
    await runCommand(page, "Project:Trust");
    await page.locator("#trust-confirm").click();
    await expect.poll(() => has().catch(() => false)).toBe(true);
});

test("no extension opens a zip, and it gets only the files of the open project", async ({ page }) => {
    await openSiteZip(page);
    await page.goto("/editor.html?url=scratch%3A&title=Test");
    await waitForProject(page);
    await gotoFile(page, "/a.txt");
    const chooser: unknown[] = [];
    page.on("filechooser", (event) => chooser.push(event));
    expect(await page.evaluate((name) => window.zed!.getService("command").isUserOnly(name), OPEN)).toBe(true);
    await writeFile(page, "configfs", "/own.js", "module.exports = function() {};");
    await writeUserConfig(page, `{ imports: ["/default.json"], commands: { "${OPEN}": { scriptUrl: "/own.js" } }, handlers: { configchanged: ["${OPEN}"] } }`);
    expect(await page.evaluate((name) => !!window.zed!.getService("command").lookup(name).scriptUrl, OPEN)).toBe(false);
    const [ran, listed] = await runInSandbox(page, `
        var session = require("zed/session");
        var fs = require("zed/fs");
        ${SETTLE}
        return Promise.all([
            settle(session.callCommand(info.path, "${OPEN}")),
            fs.listFiles()
        ]);`);
    expect(ran).toMatch(/^refused/);
    expect(JSON.stringify(listed)).not.toMatch(/index\.html|notes|zip/);
    expect(chooser).toEqual([]);
    await expect(dialog(page)).toHaveCount(0);
});

test("the code for zips is loaded only for a zip, and leftovers are removed at a later start", async ({ page }) => {
    await withoutFilePicker(page);
    const loaded: string[] = [];
    page.on("request", (request) => /\/js\/zip\/|fflate|\/assets\/(project|\w+_dialog|indicator|copy_out|write_file)-/.test(request.url()) && loaded.push(request.url()));
    // The delay of the tidying passes at once
    await page.clock.install();
    await openPicker(page);
    await page.clock.runFor(10_000);
    expect(loaded).toEqual([]);

    // As an unpack leaves it when the tab is closed
    await page.evaluate(async () => {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects", { create: true });
        const files = await (await folder.getDirectoryHandle(crypto.randomUUID(), { create: true })).getDirectoryHandle("files", { create: true });
        await files.getFileHandle("half", { create: true });
        localStorage.setItem("zedZipProjects", "1");
    });
    await page.reload();
    await expect(pickerEntry(page, "Zip File")).toBeVisible();
    await page.clock.runFor(10_000);
    // Looking fails if a folder is removed meanwhile
    await expect(async () => expect(await kept(page)).toEqual(NOTHING)).toPass({ timeout: 10_000 });
    expect(loaded).not.toEqual([]);
});
