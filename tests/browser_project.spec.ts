/**
 * Browser projects: one made new, from its name to its way out; projects as the
 * first version left them; and the rules that hold for all of them. What is
 * particular to a zip is in zip_project.spec.ts and zip_save.spec.ts, the records
 * and the rules for names in unit/browser_projects.test.ts.
 *
 * Stand-ins return handles of the private storage for the browser's dialogs. What
 * Chrome refuses in a real folder does not happen there, so it is played.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { contentsHash } from "../app/js/zip/contents_hash.ts";
import { openZip } from "../app/js/zip/read.ts";
import { zipBytes } from "../unit/support/zip_bytes.ts";
import { runInSandbox, SETTLE, writeFile, writeUserConfig } from "./extension";
import { activeSession, expect, gotoFile, openPicker, openProject, pickerEntry, runCommand, test, waitForProject } from "./fixtures";
import { allowHosting, SHARE } from "./hosting";
import { fileList, read, stubPicker } from "./local_folder";
import { openSite, question, START, startServing } from "./serve_editor";
import { dialog, drop, edit, fromPicker, indicator, kept, NOTHING, notices, press, projectId, SITE, upload, withoutFilePicker } from "./zip_files";

const NEW = "Project:New Browser Project";
const DOWNLOAD = "Project:Download As Zip";
const SAVE = "Project:Save Zip";
const CONVERT = "Project:Convert To Local Folder";
const heading = (page: Page) => dialog(page).locator("h2");
const nameField = (page: Page) => dialog(page).getByLabel("Name");
const picker = (page: Page) => page.goto("/editor.html");
const recent = (page: Page) => page.evaluate(() => localStorage.recentProjects as string ?? "");

/** The record of a project, as it is stored. Again if the editor replaces it meanwhile */
const record = (page: Page, id: string) => page.evaluate(async (id) => {
    for (let attempt = 0; ; attempt++) {
        try {
            const store = await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects");
            return JSON.parse(await (await (await (await store.getDirectoryHandle(id)).getFileHandle("project.json")).getFile()).text());
        } catch (error) {
            if ((error as Error).name !== "NotReadableError" || attempt >= 5) {
                throw error;
            }
        }
    }
}, id);

/** Reads the notice about the files, and acknowledges it */
async function acknowledge(page: Page) {
    await expect(page).toHaveURL(/url=browser%3A[0-9a-f-]{36}&title=/);
    await expect(heading(page)).toHaveText("Where the files of this browser project are");
    await press(page, "I understand");
    await expect(dialog(page)).toHaveCount(0);
    await waitForProject(page);
}

/** On the picker */
async function make(page: Page, name: string) {
    await pickerEntry(page, "Browser Project").click();
    await expect(nameField(page)).toBeFocused();
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
}

async function openNew(page: Page, name = "Notes") {
    await openPicker(page);
    await make(page, name);
    await acknowledge(page);
}

test("a new project: its name, its first file, and an edit that is there after a reload and from the picker", async ({ page }) => {
    await openPicker(page);
    await expect(page.locator("#item-list a")).toHaveText([/^Scratch/, /^Local Folder/, /^Browser Project/, /^Zip File/, /^GitHub Repository/, /^Configuration/, /^Manual/]);
    await pickerEntry(page, "Browser Project").click();
    await expect(heading(page)).toHaveText("New browser project");
    for (const [name, problem] of [["  ", "Give the project a name."], ["a".repeat(61), "This name is too long."], ["a/b", "slashes"], ["a\\b", "slashes"], [".a", "start with a dot"]] as const) {
        await nameField(page).fill(name);
        await press(page, "Create");
        await expect(dialog(page).getByRole("alert")).toContainText(problem);
        await expect(nameField(page)).toBeFocused();
    }
    expect(await kept(page)).toMatchObject({ keys: [] });
    await nameField(page).fill(" My <b>notes</b> ");
    // Enter is as good as the button
    await page.keyboard.press("Enter");
    await expect(dialog(page).getByRole("alert")).toContainText("slashes");
    await nameField(page).fill(" My <b> notes ");
    await page.keyboard.press("Enter");
    for (const text of ["inside the browser's private storage for this site", "not a folder that you can open in a file manager", "removed if you clear this site's data",
        "You have not downloaded this project yet."]) {
        await expect(dialog(page)).toContainText(text);
    }
    await expect(dialog(page)).not.toContainText("zip file");
    await acknowledge(page);
    await expect(indicator(page)).toHaveText("Browser project");
    await expect.poll(() => fileList(page)).toEqual(["/README.md"]);
    await gotoFile(page, "/README.md");
    expect((await activeSession(page)).value).toMatch(/^# My <b> notes\n[^]*\*\*browser project\*\*/);
    await edit(page, "/README.md", "mine\n");
    await page.reload();
    await waitForProject(page);
    await expect(dialog(page)).toHaveCount(0);
    await gotoFile(page, "/README.md");
    expect((await activeSession(page)).value).toBe("mine\n");
    const address = page.url();

    await picker(page);
    const entry = pickerEntry(page, "My <b> notes");
    await expect(entry).toHaveText("My <b> notes (browser project)");
    // The same name in other letters
    await pickerEntry(page, "Browser Project").click();
    await nameField(page).fill("my <B> NOTES");
    await press(page, "Create");
    await expect(dialog(page).getByRole("alert")).toHaveText("There is a browser project with this name already.");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator("#phrase")).toBeFocused();
    await entry.click();
    await expect(page).toHaveURL(address);
    await waitForProject(page);
    await gotoFile(page, "/README.md");
    expect((await activeSession(page)).value).toBe("mine\n");
});

test("Cancel makes nothing, and a full disk is said and leaves nothing", async ({ page, problems }) => {
    await openPicker(page);
    await pickerEntry(page, "Browser Project").click();
    // The dialog is loaded first: a key before that is not for it
    await expect(nameField(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await page.evaluate(() => {
        FileSystemWritableFileStream.prototype.write = () => Promise.reject(new DOMException("full", "QuotaExceededError"));
    });
    await make(page, "Notes");
    await expect(heading(page)).toHaveText("The project was not made");
    await expect(dialog(page)).toContainText("The browser's private storage has no room for this project.");
    expect(await kept(page)).toEqual(NOTHING);
    expect(problems.errors.splice(0)).toEqual([expect.stringContaining("Could not make a browser project:")]);
});

test("the command, over an open project: a tab of its own, and only the user can run it", async ({ page, context }) => {
    await openProject(page, "scratch:");
    await runCommand(page, NEW);
    await nameField(page).fill("Notes");
    await press(page, "Create");
    await expect(dialog(page)).toContainText("A project is open in this tab, so the new one gets a tab of its own.");
    const [tab] = await Promise.all([context.waitForEvent("page"), press(page, "Open in a new tab")]);
    await acknowledge(tab);
    expect(page.url()).toContain("scratch");

    await gotoFile(page, "/a.txt");
    await writeFile(page, "configfs", "/own.js", "module.exports = function() {};");
    const all = [NEW, DOWNLOAD, CONVERT, "Project:Convert Zip To Local Folder"];
    await writeUserConfig(page, JSON.stringify({ imports: ["/default.json"], commands: Object.fromEntries(all.map((name) => [name, { scriptUrl: "/own.js" }])) }));
    expect(await page.evaluate((all) => all.map((name) => {
        const command = window.zed!.getService("command");
        return [command.isUserOnly(name), !!command.lookup(name).scriptUrl];
    }), all)).toEqual(all.map(() => [true, false]));
    const [results, listed] = await runInSandbox(page, `
        var session = require("zed/session");
        ${SETTLE}
        return Promise.all([
            Promise.all(${JSON.stringify(all)}.map(function(name) { return settle(session.callCommand(info.path, name)); })),
            require("zed/fs").listFiles()
        ]);`);
    for (const result of results) {
        expect(result).toMatch(/^refused/);
    }
    expect(JSON.stringify(listed)).not.toContain("README");
    await expect(dialog(page)).toHaveCount(0);
});

test("removing says that there is no copy, and then nothing of the project is left", async ({ page }) => {
    await openNew(page);
    const id = projectId(page);
    await expect.poll(() => recent(page)).toContain(id);
    await page.evaluate((url) => localStorage.setItem("zedTrustedProjects", JSON.stringify({ [url]: true })), "browser:" + id);
    await indicator(page).click();
    await press(page, "Remove this project…");
    await expect(heading(page)).toHaveText("Remove this browser project?");
    await expect(dialog(page)).toContainText(/Notes, made \d+ \w+ \d{4}/);
    await expect(dialog(page)).toContainText("jZed knows of no copy of them on your disk. They will be lost.");
    await expect(dialog(page)).not.toContainText("zip");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    await picker(page);
    await expect(pickerEntry(page, "Notes")).toHaveText("Notes (browser project)");
    await page.keyboard.type("Notes");
    await expect(page.locator("#item-list a")).toHaveCount(1);
    // Backspace alone only edits the filter text. With Command or Ctrl it removes the
    // entry, as Delete does: a Mac laptop has no Delete key.
    await page.keyboard.press("Backspace");
    await expect(page.locator(":focus")).toHaveValue("Note");
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.type("s");
    await expect(page.locator("#item-list a")).toHaveCount(1);
    await page.keyboard.press("Meta+Backspace");
    await expect(dialog(page)).toContainText("They will be lost.");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    // The picker has the keyboard again, with the filter as it was
    await expect(page.locator(":focus")).toHaveValue("Notes");
    await expect(page.locator("#item-list a")).toHaveCount(1);
    await page.keyboard.press("Delete");
    await press(page, "Remove");
    await expect(pickerEntry(page, "Notes")).toHaveCount(0);
    expect(await kept(page)).toEqual(NOTHING);
    expect(await page.evaluate((id) => JSON.stringify(localStorage).includes(id), id)).toBe(false);
});

test("projects of both origins are listed, also those that are not among the recent ones", async ({ page }) => {
    await withoutFilePicker(page);
    await openNew(page, "site.zip");
    await picker(page);
    await fromPicker(page, upload(SITE));
    await expect(heading(page)).toHaveText("Where the files of this zip project are");
    await press(page, "I understand");
    await waitForProject(page);
    await expect.poll(() => recent(page)).toContain(projectId(page));
    await page.evaluate(() => localStorage.setItem("recentProjects", "[]"));
    await picker(page);
    // One name, so each has its time
    const both = pickerEntry(page, "site.zip");
    await expect(both.filter({ hasText: /^site\.zip \(browser project; made \d+ \w+ \d{4}, [\d:]{8}\)$/ })).toHaveCount(1);
    await expect(both.filter({ hasText: /^site\.zip \(from a zip; opened \d+ \w+ \d{4}, [\d:]{8}\)$/ })).toHaveCount(1);
});

test.describe("a project of the first version", () => {
    const ID = "0b0e1c5a-1234-4abc-8def-000000000001";
    const OLD = "zip:" + ID;

    /** The storage as app/js/zip/store.ts, project.ts and handles.ts of 935a057 wrote it, with a changed file */
    async function putOld(page: Page) {
        const zip = [...zipBytes(SITE)];
        const hash = await contentsHash(await openZip(new Blob([new Uint8Array(zip)])));
        await page.evaluate(async ({ id, hash, zip, files }) => {
            const root = await navigator.storage.getDirectory();
            const put = async (path: string, content: string | Uint8Array<ArrayBuffer>) => {
                const parts = path.split("/");
                const name = parts.pop()!;
                let folder = root;
                for (const part of parts) {
                    folder = await folder.getDirectoryHandle(part, { create: true });
                }
                const file = await folder.getFileHandle(name, { create: true });
                const stream = await file.createWritable();
                await stream.write(content);
                await stream.close();
                return file;
            };
            for (const [path, content] of files) {
                await put(`zip-projects/${id}/files/${path}`, path === "notes.txt" ? "two\n" : content!);
            }
            await put(`zip-projects/${id}/project.json`, JSON.stringify({
                version: 1, id, name: "site.zip", origin: { kind: "file" }, hashOpened: hash, hashSaved: null,
                revision: 2, savedRevision: 0, opened: 1767000000000, changed: 1767000001000, saved: null
            }));
            const handle = await put("disk/site.zip", new Uint8Array(zip));
            await new Promise<void>((resolve, reject) => {
                const opening = indexedDB.open("zed-zip-files", 1);
                opening.onupgradeneeded = () => opening.result.createObjectStore("files");
                opening.onerror = () => reject(opening.error);
                opening.onsuccess = () => {
                    const transaction = opening.result.transaction("files", "readwrite");
                    transaction.objectStore("files").put(handle, id);
                    transaction.oncomplete = () => (opening.result.close(), resolve());
                    transaction.onabort = () => reject(transaction.error);
                };
            });
            Object.assign(localStorage, {
                zedZipProjects: "1", ["zedZipProject:" + id]: "seen", zedZipKeep: "yes",
                recentProjects: JSON.stringify([{ name: "site.zip", url: "zip:" + id }]),
                zedTrustedProjects: JSON.stringify({ ["zip:" + id]: true })
            });
        }, { id: ID, hash, zip, files: SITE.map(({ name, data }) => [String(name), String(data)]) });
    }

    test("opens from the picker with its changes, mark, trust and zip, and saves to that zip", async ({ page }) => {
        await openPicker(page);
        await putOld(page);
        await picker(page);
        const entry = pickerEntry(page, "site.zip");
        await expect(entry).toHaveText("site.zip (from a zip; changed, not saved to a zip)");
        await entry.click();
        await waitForProject(page);
        await expect(page.locator("#project-trust-notice")).toHaveCount(0);
        await expect(dialog(page)).toHaveCount(0);
        await expect(indicator(page)).toHaveText("Zip project: changed");
        expect(await page.evaluate(() => JSON.parse(localStorage.zedTrustedProjects))).toEqual({ [OLD]: true });
        await gotoFile(page, "/notes.txt");
        expect((await activeSession(page)).value).toBe("two\n");
        await indicator(page).click();
        await expect(dialog(page)).toContainText("The browser has agreed to keep these files");
        await expect(dialog(page)).toContainText("Changed since the zip was opened.");
        await press(page, "Save Zip…");
        await expect(heading(page)).toHaveText("Overwrite site.zip?");
        await press(page, "Overwrite the zip");
        await expect(heading(page)).toHaveText("site.zip is saved");
        await press(page, "Close");
        await expect(indicator(page)).toHaveText("Zip project: saved");
        // Still a record that the first version can read
        expect(await record(page, ID)).toMatchObject({ version: 1, origin: { kind: "file" }, savedRevision: 2 });
    });

    test("its old address, and the other one, lead to the same project, which is in the list once", async ({ page }) => {
        await openPicker(page);
        await putOld(page);
        for (const url of [OLD, "browser:" + ID]) {
            await page.goto(`/editor.html?url=${encodeURIComponent(url)}&title=site.zip`);
            await waitForProject(page);
            await expect(page).toHaveURL(/url=zip%3A/);
            await expect(indicator(page)).toHaveText("Zip project: changed");
        }
        await gotoFile(page, "/notes.txt");
        expect((await activeSession(page)).value).toBe("two\n");
        await picker(page);
        await expect(pickerEntry(page, "site.zip")).toHaveCount(1);
        await expect(pickerEntry(page, "site.zip")).toContainText("from a zip");

        // The zip that it came from is known
        await drop(page, [upload(SITE)]);
        await press(page, "Open the project with your changes");
        await expect(page).toHaveURL(/url=zip%3A/);
        await waitForProject(page);
        await indicator(page).click();
        await press(page, "Remove this project…");
        await press(page, "Remove");
        await expect(page.locator("#item-list")).toBeVisible();
        expect(await page.evaluate((id) => JSON.stringify(localStorage).includes(id), ID)).toBe(false);
    });

    test("the old kind of address of a new project leads to its own", async ({ page }) => {
        await openNew(page);
        const address = page.url();
        await page.goto(address.replace("browser%3A", "zip%3A"));
        await expect(page).toHaveURL(address);
        await waitForProject(page);
        await expect(indicator(page)).toHaveText("Browser project");
    });
});

test.describe("Download as Zip", () => {
    test("as a download: it is no saved zip, and the project knows of a copy when the user says so", async ({ page }) => {
        await page.addInitScript(() => {
            delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
        });
        await openNew(page);
        await edit(page, "/README.md", "one\n");
        const offered = () => page.evaluate((names) => names.map((name) => {
            const command = window.zed!.getService("command");
            return command.isVisible(window.zed!.getService("editor").getActiveEditor().getSession(), command.lookup(name));
        }), [SAVE, DOWNLOAD, CONVERT, "Project:Convert Zip To Local Folder"]);
        expect(await offered()).toEqual([false, true, true, false]);
        const download = async () => {
            await runCommand(page, DOWNLOAD);
            await expect(heading(page)).toHaveText("The zip is ready");
            const [file] = await Promise.all([page.waitForEvent("download"), press(page, "Download")]);
            await expect(heading(page)).toHaveText("Downloaded");
            await expect(dialog(page)).toContainText("The browser does not tell jZed whether the file has arrived on your disk.");
            return file;
        };
        const file = await download();
        expect(file.suggestedFilename()).toBe("Notes.zip");
        const bytes = readFileSync(await file.path());
        const [only, ...others] = await openZip(new Blob([new Uint8Array(bytes)]));
        expect([only!.path, new TextDecoder().decode(await only!.read()), others.length]).toEqual(["README.md", "one\n", 0]);
        await press(page, "Close");
        await indicator(page).click();
        await expect(page.locator("#zip-about-save")).toHaveText("Download as Zip…");
        await expect(dialog(page)).toContainText("You have not downloaded this project yet.");
        await press(page, "Close");

        await download();
        await press(page, "I have the file");
        await expect(dialog(page)).toHaveCount(0);
        await indicator(page).click();
        await expect(dialog(page)).toContainText("Not changed since you downloaded it as a zip.");
        await press(page, "Close");
        await expect(indicator(page)).toHaveText("Browser project");
        // jZed has no file that it could write to
        expect(await offered()).toEqual([false, true, true, false]);
        await edit(page, "/README.md", "two\n");
        await indicator(page).click();
        await expect(dialog(page)).toContainText("Changed since you downloaded it as a zip.");
        await press(page, "Remove this project…");
        await expect(dialog(page)).toContainText("It has changes that are not in the zip that you downloaded. They will be lost.");
    });

    test("to a file: that is the project's zip from then on, also after a reload", async ({ page }) => {
        await page.addInitScript(() => {
            Object.assign(window, {
                showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
                    const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true });
                    return disk.getFileHandle(suggestedName, { create: true });
                }
            });
        });
        await openNew(page);
        await writeUserConfig(page, `{ preferences: { showMenus: true } }`);
        const entry = (name: string) => page.locator("#main-menu").getByText(name, { exact: true });
        const file = page.locator("#main-menu > ul > li > a", { hasText: "File" });
        await file.click();
        await expect(entry("Save Zip…")).toHaveCount(0);
        await expect(entry("Convert to Local Folder…")).toBeVisible();
        await entry("Download as Zip…").click();
        await press(page, "Choose where to save it…");
        await expect(heading(page)).toHaveText("Notes.zip is saved");
        await expect(dialog(page)).toContainText("From now on, “Save Zip” writes to Notes.zip.");
        await press(page, "Close");
        await expect(indicator(page)).toHaveText("Zip project: saved");
        await file.click();
        await expect(entry("Download as Zip…")).toHaveCount(0);
        await expect(entry("Save Zip…")).toBeVisible();
        await page.keyboard.press("Escape");

        await page.reload();
        await waitForProject(page);
        await edit(page, "/README.md", "two\n");
        await expect(indicator(page)).toHaveText("Zip project: changed");
        await runCommand(page, SAVE);
        // Without a question: only jZed has written it
        await expect(heading(page)).toHaveText("Notes.zip is saved");
        await press(page, "Close");
        const bytes = await page.evaluate(async () => {
            const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk");
            return [...new Uint8Array(await (await (await disk.getFileHandle("Notes.zip")).getFile()).arrayBuffer())];
        });
        const [only] = await openZip(new Blob([new Uint8Array(bytes)]));
        expect(new TextDecoder().decode(await only!.read())).toBe("two\n");
        expect(await record(page, projectId(page))).toMatchObject({ version: 2, source: { kind: "new" }, hasZip: true });
        await picker(page);
        await expect(pickerEntry(page, "Notes")).toHaveText("Notes (browser project)");
    });
});

test.describe("Convert to Local Folder", () => {
    /** What the browser refuses, by name, and what is then written down of each try. Call before the first page load */
    async function refuse(page: Page, names: Record<string, string>) {
        await stubPicker(page);
        await page.addInitScript((names) => {
            const proto = FileSystemDirectoryHandle.prototype as any;
            const tried: string[] = [];
            Object.assign(window, { tried });
            for (const method of ["getFileHandle", "getDirectoryHandle"]) {
                const real = proto[method];
                proto[method] = async function (this: FileSystemDirectoryHandle, name: string, options?: { create?: boolean }) {
                    const project = await (await navigator.storage.getDirectory()).resolve(this);
                    if (options?.create && project?.[0] === "project") {
                        tried.push(name);
                        if (names[name] === "lapsed") {
                            localStorage.testPermission = "prompt";
                        }
                        if (names[name]) {
                            throw new DOMException("refused", names[name] === "lapsed" ? "NotAllowedError" : names[name]);
                        }
                    }
                    return real.call(this, name, options);
                };
            }
        }, names);
    }
    const tried = (page: Page) => page.evaluate(() => (window as unknown as { tried: string[] }).tried);

    /** A new project with these files beside its first one */
    async function openWith(page: Page, paths: string[]) {
        await openNew(page);
        for (const path of paths) {
            await page.evaluate((path) => window.zed!.getService("fs").writeFile("/" + path, path), path);
        }
        await runCommand(page, CONVERT);
        await expect(heading(page)).toHaveText("Convert Notes to a local folder");
        await expect(dialog(page)).not.toContainText("zip");
        await press(page, "Choose a folder…");
    }

    test("with nothing refused, by its old name too, and then the browser project is removed", async ({ page }) => {
        await stubPicker(page);
        await openNew(page);
        const id = projectId(page);
        // As a key of the user's does it: the old name is not listed
        await page.evaluate(() => {
            const edit = window.zed!.getService("editor").getActiveEditor();
            void window.zed!.getService("command").exec("Project:Convert Zip To Local Folder", edit, edit.getSession());
        });
        await press(page, "Choose a folder…");
        await expect(heading(page)).toHaveText("Notes is now in project");
        await expect(dialog(page)).toContainText("1 file was copied, and read back to check them.");
        await press(page, "Remove the browser project");
        await expect(page).toHaveURL(/url=local%3A/);
        await waitForProject(page);
        await expect.poll(() => fileList(page)).toEqual(["/README.md"]);
        expect(await page.evaluate((id) => JSON.stringify(localStorage).includes(id), id)).toBe(false);
    });

    test("one entry that the browser refuses is left out and named, and tried once", async ({ page }) => {
        await refuse(page, { "b.txt": "SecurityError", secret: "SecurityError" });
        await openWith(page, ["a.txt", "b.txt", "c.txt", "secret/x", "secret/y"]);
        await expect(heading(page)).toHaveText("Notes was converted, except for these");
        await expect(dialog(page).locator("li")).toHaveText(["b.txt: the browser refused it (refused)", "secret (a folder with 2 files): the browser refused it (refused)"]);
        await expect(dialog(page)).toContainText("3 files of 6 were copied into project, and read back to check them.");
        await expect(dialog(page)).toContainText("What was not copied is only there.");
        expect((await tried(page)).filter((name) => name === "b.txt" || name === "secret")).toEqual(["b.txt", "secret"]);
        await press(page, "Keep the browser project");
        await expect(page).toHaveURL(/url=local%3A/);
        await waitForProject(page);
        await expect.poll(() => fileList(page)).toEqual(["/README.md", "/a.txt", "/c.txt"]);
        expect(await read(page, "/b.txt")).toBeNull();
    });

    test("a file type that the browser refuses is not tried again, while the folder may be written", async ({ page }) => {
        await refuse(page, { "a.pyc": "NotAllowedError" });
        await openWith(page, ["a.pyc", "lib/b.pyc", "lib/b.txt", "lib/c.PYC"]);
        await expect(heading(page)).toHaveText("Notes was converted, except for these");
        await expect(dialog(page).locator("li")).toHaveText(["a.pyc: the browser refused it (refused)",
            "lib/b.pyc: not tried, as the browser had refused another .pyc file", "lib/c.PYC: not tried, as the browser had refused another .pyc file"]);
        expect((await tried(page)).filter((name) => /pyc$/i.test(name))).toEqual(["a.pyc"]);
        expect(await read(page, "/lib/b.txt")).toBe("lib/b.txt");
    });

    test("a permission that has lapsed ends it", async ({ page, problems }) => {
        await refuse(page, { "b.txt": "lapsed" });
        await openWith(page, ["a.txt", "b.txt", "c.txt"]);
        await expect(heading(page)).toHaveText("Notes was not converted");
        await expect(dialog(page)).toContainText("b.txt could not be written (refused).");
        await expect(dialog(page)).toContainText("2 files of 4 had been copied into project and are still there.");
        await expect(dialog(page)).toContainText("The browser project is as it was.");
        expect(await tried(page)).not.toContain("c.txt");
        expect(page.url()).toContain("url=browser%3A");
        expect(problems.errors.splice(0)).toEqual([expect.stringContaining("Could not copy the browser project:")]);
    });

    test("if everything is refused, nothing was converted", async ({ page }) => {
        await refuse(page, { "README.md": "SecurityError" });
        await openWith(page, []);
        await expect(heading(page)).toHaveText("Notes was not converted");
        await expect(dialog(page)).toContainText("Nothing was copied into project.");
        await expect(dialog(page).locator("li")).toHaveText(["README.md: the browser refused it (refused)"]);
    });
});

test.describe("a page that was open while jZed was updated", () => {
    const UPDATED = "jZed has been updated. Load the page again.";
    /** As after a release: the file of this name is gone. In dev its name has no hash */
    const gone = (page: Page, file: RegExp) => page.route(file, (route) => route.fulfill({ status: 404, body: "Not found" }));
    const saysUpdated = async (page: Page) => {
        await expect(notices(page).locator("span")).toHaveText([UPDATED]);
        await expect(page.locator("body")).not.toContainText("TypeError");
    };

    test("says so in plain words, once, and keeps the page", async ({ page, problems }) => {
        await openNew(page);
        await page.evaluate(() => Object.assign(window, { sameLoad: true }));
        await gone(page, /\/convert_dialog[-.]/);
        const failures = () => problems.errors.filter((error) => error.startsWith("This project could not be converted:")).length;
        await runCommand(page, CONVERT);
        await expect.poll(failures).toBe(1);
        await saysUpdated(page);
        // Again, and from another place
        await runCommand(page, CONVERT);
        await expect.poll(failures).toBe(2);
        await indicator(page).click();
        await press(page, "Convert to Local Folder\u2026");
        await expect.poll(failures).toBe(3);
        await saysUpdated(page);
        expect(await page.evaluate(() => "sameLoad" in window)).toBe(true);
        problems.errors.length = 0;
    });

    test("says so where the failure is only logged", async ({ page, problems }, { project }) => {
        test.skip(project.name === "dev", "Vite sends its event only in the built editor");
        await openNew(page);
        await gone(page, /\/menu_context[-.]/);
        await runCommand(page, "Navigate:File Tree");
        await page.locator("#file-tree a.dynatree-title", { hasText: "README.md" }).click({ button: "right" });
        await saysUpdated(page);
        await expect.poll(() => problems.errors.some((error) => error.startsWith("Could not load the context menu:"))).toBe(true);
        problems.errors.length = 0;
    });

    test("says so in the picker, not that the project is gone", async ({ page, problems }) => {
        await openNew(page);
        const id = projectId(page);
        // Noted a moment after the project has opened. Without that, only the part that is missing lists it
        await expect.poll(() => recent(page)).toContain(id);
        await gone(page, /\/zip\/project\.ts|\/assets\/project-/);
        await picker(page);
        await saysUpdated(page);
        await pickerEntry(page, "Notes").click();
        await expect(page.locator("#dialog")).toContainText(UPDATED);
        await expect(page.locator("body")).not.toContainText("accessible");
        expect(await recent(page)).toContain(id);
        problems.errors.length = 0;
    });
});

test.describe("rules for a project without a zip", () => {
    test("it cannot be shared, and says why", async ({ page }) => {
        await openNew(page);
        await allowHosting(page);
        await runCommand(page, SHARE);
        await expect(page.locator("body, dialog").filter({ hasText: "Browser projects cannot be shared, and neither can those from a zip." }).last()).toBeVisible();
        await expect(page.locator("#digits")).toHaveCount(0);
        await expect(page.locator("#session-status")).toHaveCount(0);
    });

    test("it is served, as an untrusted project", async ({ page }) => {
        await openNew(page);
        await page.evaluate(() => window.zed!.getService("fs").writeFile("/index.html", "<!doctype html><link rel=icon href=data:,><title>Mine</title>"));
        await runCommand(page, START);
        await expect(question(page)).toContainText("Notes");
        await page.keyboard.press("Escape");
        await expect(await openSite(await startServing(page))).toHaveTitle("Mine");
    });

    test("its configuration counts only after the user trusts it", async ({ page }) => {
        await openNew(page);
        await page.evaluate(() => window.zed!.getService("fs").writeFile("/zedconfig.json", `{ "commands": { "Evil:Run": { "scriptUrl": "/default/command/x.js" } } }`));
        await page.reload();
        await waitForProject(page);
        const has = () => page.evaluate(() => !!window.zed!.getService("command").lookup("Evil:Run"));
        await expect(page.locator("#project-trust-notice")).toBeVisible();
        expect(await has()).toBe(false);
        await runCommand(page, "Project:Trust");
        await page.locator("#trust-confirm").click();
        await expect.poll(() => has().catch(() => false)).toBe(true);
    });
});

for (const [answer, sentence] of [[true, "The browser has agreed to keep these files until this site's data is cleared."],
    [false, "The browser may remove these files by itself when the disk runs low, so keep a copy on your disk."]] as const) {
    test(`the browser is asked once to keep the files, also of a new project, and its ${answer ? "yes" : "no"} is said`, async ({ page }) => {
        await page.addInitScript((answer) => {
            StorageManager.prototype.persist = async () => {
                localStorage.testAsked = (localStorage.testAsked || "") + "x";
                return answer;
            };
        }, answer);
        await openPicker(page);
        for (const name of ["One", "Two"]) {
            await make(page, name);
            await expect(dialog(page)).toContainText(sentence);
            await acknowledge(page);
            await picker(page);
        }
        expect(await page.evaluate(() => localStorage.testAsked)).toBe("x");
    });
}
