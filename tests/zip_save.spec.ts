/**
 * A zip project leaves the browser again: "Save Zip" and "Convert to Local
 * Folder"; and the questions about a zip that is known, or dropped on a project.
 *
 * The browser's dialogs for files and folders cannot be automated. Stand-ins
 * return handles of the private storage, whose folder `disk` plays the user's
 * disk. Reading and writing through them is real. What the browser itself asks,
 * and its refusals on a real disk, are not tested here.
 */
import { readFileSync } from "node:fs";
import type { Download, Page } from "@playwright/test";
import { contentsHash } from "../app/js/zip/contents_hash.ts";
import { openZip } from "../app/js/zip/read.ts";
import { zipBytes, type RawEntry } from "../unit/support/zip_bytes.ts";
import { activeSession, expect, gotoFile, openPicker, openProject, pickerEntry, runCommand, test, waitForProject, type Problems } from "./fixtures";
import { writeUserConfig } from "./extension";
import { fileList, read, stubPicker, write } from "./local_folder";
import { acknowledge, dialog, drop, edit, fromPicker, indicator, kept, NOTHING, openSiteZip, press, projectId, SITE, upload, withoutFilePicker } from "./zip_files";

const SAVE = "Project:Save Zip";
const CONVERT = "Project:Convert To Local Folder";
const heading = (page: Page) => dialog(page).locator("h2");
const focused = (page: Page, name: string) => expect(dialog(page).getByRole("button", { name, exact: true })).toBeFocused();

/** That exactly this was logged, which is expected in the test */
function expectError(problems: Problems, text: string) {
    expect(problems.errors.splice(0)).toEqual([expect.stringContaining(text)]);
}

/** `site.zip` on the "disk", as it was at first */
const ORIGINAL = Buffer.from(zipBytes(SITE));
const EDITED = SITE.map((entry) => entry.name === "notes.txt" ? { ...entry, data: "two\n" } : entry);

const hashOf = async (bytes: Uint8Array) => contentsHash(await openZip(new Blob([new Uint8Array(bytes)])));
const hashOfEntries = (entries: RawEntry[]) => hashOf(zipBytes(entries));

/** The bytes of a file on the "disk", or null */
async function onDisk(page: Page, name: string): Promise<Buffer | null> {
    const bytes = await page.evaluate(async (name) => {
        try {
            const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk");
            return [...new Uint8Array(await (await (await disk.getFileHandle(name)).getFile()).arrayBuffer())];
        } catch (error) {
            if ((error as Error).name === "NotFoundError") {
                return null;
            }
            throw error;
        }
    }, name);
    return bytes && Buffer.from(bytes);
}

/**
 * `localStorage.testSave` is the name that the user "chooses" when saving, "-" for
 * Cancel. As in Chrome, the chosen file is there and empty at once, and a press is needed.
 */
async function stubDisk(page: Page) {
    await stubPicker(page);
    await page.addInitScript(() => {
        const file = async (name: string, create = false) =>
            (await (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true })).getFileHandle(name, { create });
        Object.assign(window, {
            showOpenFilePicker: async () => [await file("site.zip")],
            showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
                localStorage.testSuggested = suggestedName;
                if (!navigator.userActivation.isActive) {
                    throw new DOMException("no press", "SecurityError");
                }
                if (localStorage.testSave === "-") {
                    throw new DOMException("", "AbortError");
                }
                const handle = await file(localStorage.testSave || suggestedName, true);
                await (await handle.createWritable()).close();
                return handle;
            }
        });
    });
}

/** Opens `disk/site.zip`, with its handle, and changes a file */
async function openFromDisk(page: Page, entries = SITE) {
    await stubDisk(page);
    await openPicker(page);
    await write(page, "/site.zip", [...zipBytes(entries)], "disk");
    await pickerEntry(page, "Zip File").click();
    await acknowledge(page);
    await edit(page, "/notes.txt", "two\n");
    await expect(indicator(page)).toHaveText("Zip project: changed");
}

const picker = (page: Page) => page.goto("/editor.html");

/** Reads a download, and presses what starts it */
async function download(page: Page): Promise<{ file: Download; bytes: Buffer }> {
    const [file] = await Promise.all([page.waitForEvent("download"), press(page, "Download")]);
    return { file, bytes: readFileSync(await file.path()) };
}

test.describe("Save Zip", () => {
    test("as a download: the zip has the changes, and only the user can say that it arrived", async ({ page }) => {
        await page.addInitScript(() => {
            delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
        });
        await openSiteZip(page);
        await edit(page, "/notes.txt", "two\n");
        await runCommand(page, SAVE);
        await expect(heading(page)).toHaveText("The zip is ready");
        const { file, bytes } = await download(page);
        expect(file.suggestedFilename()).toBe("site.zip");
        expect(await hashOf(bytes)).toBe(await hashOfEntries(EDITED));
        await expect(heading(page)).toHaveText("Downloaded");
        await expect(dialog(page)).toContainText("The browser does not tell jZed whether the file has arrived on your disk.");
        await expect(dialog(page)).not.toContainText("is saved");
        await focused(page, "Close");
        await press(page, "Close");
        await expect(indicator(page)).toHaveText("Zip project: changed");

        await runCommand(page, SAVE);
        await download(page);
        await press(page, "I have the file");
        await expect(dialog(page)).toHaveCount(0);
        await expect(indicator(page)).toHaveText("Zip project: saved");
        await indicator(page).click();
        await expect(dialog(page)).toContainText("Not changed since the zip was saved.");
        const address = page.url();
        await picker(page);
        await expect(pickerEntry(page, "site.zip")).toHaveText("site.zip (from a zip)");

        // The saved zip leads to its project, without a question
        await drop(page, [{ ...upload([], "other.zip"), buffer: bytes }]);
        await expect(dialog(page)).toContainText("This zip is already unpacked in this browser");
        await press(page, "Open the project");
        await expect(page).toHaveURL(address);
        await waitForProject(page);

        // The one that was opened first does not have what is in the project
        await picker(page);
        await drop(page, [upload(SITE)]);
        await expect(dialog(page)).toContainText("It has been changed since");
    });

    test("over the zip that was opened: asks once, and again if something else has changed the file", async ({ page }) => {
        await openFromDisk(page);
        // The half second in which a press meant for something else is not taken lasts until the test ends it
        await page.evaluate(() => {
            const real = window.setTimeout;
            Object.assign(window, { realTimeout: real });
            window.setTimeout = ((run: () => void, delay: number, ...rest: unknown[]) => delay === 500 ?
                (Object.assign(window, { endDelay: run }), 0) : real(run, delay, ...rest)) as typeof setTimeout;
        });
        await runCommand(page, SAVE);
        await expect(heading(page)).toHaveText("Overwrite site.zip?");
        const overwrite = dialog(page).getByRole("button", { name: "Overwrite the zip" });
        await expect(overwrite).toBeDisabled();
        await page.evaluate(() => {
            (window as unknown as { endDelay(): void }).endDelay();
            window.setTimeout = (window as unknown as { realTimeout: typeof setTimeout }).realTimeout;
        });
        await expect(overwrite).toBeEnabled();
        for (const text of ["folders without files", "the dates of the files", "run as a program", "__MACOSX"]) {
            await expect(dialog(page)).toContainText(text);
        }
        await focused(page, "Cancel");
        await press(page, "Cancel");
        await expect(dialog(page)).toHaveCount(0);
        expect(await onDisk(page, "site.zip")).toEqual(ORIGINAL);
        await expect(indicator(page)).toHaveText("Zip project: changed");

        await runCommand(page, SAVE);
        await press(page, "Overwrite the zip");
        await expect(heading(page)).toHaveText("site.zip is saved");
        await press(page, "Close");
        expect(await hashOf((await onDisk(page, "site.zip"))!)).toBe(await hashOfEntries(EDITED));
        await expect(indicator(page)).toHaveText("Zip project: saved");

        await edit(page, "/notes.txt", "one\n");
        await expect(indicator(page)).toHaveText("Zip project: changed");
        await runCommand(page, SAVE);
        await expect(heading(page)).toHaveText("site.zip is saved");
        await press(page, "Close");
        expect(await hashOf((await onDisk(page, "site.zip"))!)).toBe(await hashOfEntries(SITE));

        await write(page, "/site.zip", "of another program", "disk");
        await runCommand(page, SAVE);
        await expect(dialog(page)).toContainText("site.zip has been changed or moved since jZed wrote it.");
        await press(page, "Cancel");
        expect(String(await onDisk(page, "site.zip"))).toBe("of another program");
    });

    test("as a new file: the old zip stays, and the new one is the project's zip from then on", async ({ page }) => {
        await openFromDisk(page);
        await page.evaluate(() => (localStorage.testSave = "-"));
        await runCommand(page, SAVE);
        await press(page, "Save as a new file");
        await press(page, "Choose where to save it…");
        // Nothing chosen: the zip is still offered
        await expect.poll(() => page.evaluate(() => localStorage.testSuggested)).toBe("site.zip");
        await expect(heading(page)).toHaveText("The zip is ready");
        await page.evaluate(() => (localStorage.testSave = "new.zip"));
        await press(page, "Choose where to save it…");
        await expect(heading(page)).toHaveText("new.zip is saved");
        await expect(dialog(page)).toContainText("From now on, “Save Zip” writes to new.zip.");
        await press(page, "Close");
        await expect(indicator(page)).toHaveText("Zip project: saved");
        expect(await onDisk(page, "site.zip")).toEqual(ORIGINAL);
        expect(await hashOf((await onDisk(page, "new.zip"))!)).toBe(await hashOfEntries(EDITED));

        await edit(page, "/notes.txt", "one\n");
        await runCommand(page, SAVE);
        await expect(heading(page)).toHaveText("new.zip is saved");
        expect(await onDisk(page, "site.zip")).toEqual(ORIGINAL);
        expect(await hashOf((await onDisk(page, "new.zip"))!)).toBe(await hashOfEntries(SITE));
    });

    test("a refused permission is not a saved zip, and a new file can be made", async ({ page }) => {
        await openFromDisk(page);
        await page.evaluate(() => Object.assign(localStorage, { testPermission: "prompt", testGrant: "denied" }));
        await runCommand(page, SAVE);
        await press(page, "Overwrite the zip");
        await expect(heading(page)).toHaveText("site.zip was not changed");
        expect(await page.evaluate(() => localStorage.testRequests)).toBe("gesture;");
        await press(page, "Cancel");
        expect(await onDisk(page, "site.zip")).toEqual(ORIGINAL);
        await expect(indicator(page)).toHaveText("Zip project: changed");

        await runCommand(page, SAVE);
        await press(page, "Overwrite the zip");
        await page.evaluate(() => (localStorage.testSave = "new.zip"));
        await press(page, "Save as a new file");
        await press(page, "Choose where to save it…");
        await expect(heading(page)).toHaveText("new.zip is saved");
        expect(await onDisk(page, "site.zip")).toEqual(ORIGINAL);

        // Allowed when asked again, for the file that jZed has written
        await press(page, "Close");
        await page.evaluate(() => Object.assign(localStorage, { testPermission: "prompt", testGrant: "granted" }));
        await runCommand(page, SAVE);
        await expect(dialog(page)).toContainText("jZed has written new.zip before.");
        await press(page, "Overwrite the zip");
        await expect(heading(page)).toHaveText("new.zip is saved");
    });

    for (const step of ["write", "close"] as const) {
        test(`a failure of "${step}" leaves the zip on the disk as it was`, async ({ page, problems }) => {
            await openFromDisk(page);
            await page.evaluate((step) => {
                FileSystemWritableFileStream.prototype[step] = () => Promise.reject(new DOMException("full", "QuotaExceededError"));
            }, step);
            await runCommand(page, SAVE);
            await press(page, "Overwrite the zip");
            await expect(heading(page)).toHaveText("site.zip was not saved");
            await expect(dialog(page)).toContainText("site.zip is as it was before.");
            await press(page, "Close");
            expect(await onDisk(page, "site.zip")).toEqual(ORIGINAL);
            await expect(indicator(page)).toHaveText("Zip project: changed");
            expectError(problems, "Could not write the zip:");
        });
    }

    test("what is read back is compared", async ({ page, problems }) => {
        await openFromDisk(page);
        await page.evaluate(() => {
            const real = FileSystemWritableFileStream.prototype.write;
            FileSystemWritableFileStream.prototype.write = function (data) {
                return real.call(this, data instanceof Blob ? data.slice(0, 10) : data);
            };
        });
        await runCommand(page, SAVE);
        await press(page, "Overwrite the zip");
        await expect(heading(page)).toHaveText("site.zip was not saved");
        await expect(dialog(page)).toContainText("what jZed read back from it is something else");
        await press(page, "Close");
        await expect(indicator(page)).toHaveText("Zip project: changed");
        expectError(problems, "Could not write the zip:");
    });

    for (const [when, method, text] of [["is made", "getFile", "Making the zip: 1 of 3 files"], ["is written", "write", "Writing the zip…"]] as const) {
        test(`Cancel while the zip ${when} writes nothing`, async ({ page }) => {
            await openFromDisk(page);
            await page.evaluate((method) => {
                // The second file, or the first piece of the zip, waits until the test lets it go on
                const proto = (method === "write" ? FileSystemWritableFileStream : FileSystemFileHandle).prototype as any;
                const real = proto[method];
                const hold = new Promise((resolve) => Object.assign(window, { goOn: resolve }));
                proto[method] = async function (...values: unknown[]) {
                    if (method === "write" ? values[0] instanceof Blob : this.name === "a.js") {
                        await hold;
                    }
                    return real.apply(this, values);
                };
            }, method);
            await runCommand(page, SAVE);
            await press(page, "Overwrite the zip");
            await expect(page.locator("#zip-progress")).toContainText(text);
            await press(page, "Cancel");
            await expect(page.locator("#zip-progress")).toHaveText("Stopping…");
            await page.evaluate(() => (window as unknown as { goOn(): void }).goOn());
            await expect(dialog(page)).toHaveCount(0);
            expect(await onDisk(page, "site.zip")).toEqual(ORIGINAL);
            await expect(indicator(page)).toHaveText("Zip project: changed");
        });
    }

    test("what is not saved yet in the editor is in the zip", async ({ page }) => {
        await openFromDisk(page);
        await page.evaluate(() => {
            window.zed!.getService("config").getPreferences().saveTimeout = 0;
            const edit = window.zed!.getService("editor").getActiveEditor();
            edit.getSession().setValue("one\n");
            // At once: opening the command box would save it as well
            void window.zed!.getService("command").exec("Project:Save Zip", edit, edit.getSession());
        });
        await press(page, "Overwrite the zip");
        await expect(heading(page)).toHaveText("site.zip is saved");
        expect(await hashOf((await onDisk(page, "site.zip"))!)).toBe(await hashOfEntries(SITE));
    });

    test("an open file that cannot be saved ends it: neither a zip nor a folder gets old text", async ({ page, problems }) => {
        await openFromDisk(page);
        await page.evaluate(() => {
            const fs = window.zed!.getService("fs");
            fs.writeFile = fs.writeChecked = () => Promise.reject(new Error("no"));
            window.zed!.getService("editor").getActiveEditor().getSession().setValue("three\n");
        });
        for (const [command, title] of [[SAVE, "site.zip was not saved"], [CONVERT, "site.zip was not converted"]] as const) {
            await runCommand(page, command);
            await expect(heading(page)).toHaveText(title);
            await expect(dialog(page)).toContainText("Some open files could not be saved to the browser's private storage.");
            await press(page, "Close");
            await expect(dialog(page)).toHaveCount(0);
        }
        expect(await onDisk(page, "site.zip")).toEqual(ORIGINAL);
        // Each attempt to save it was logged
        problems.errors.length = 0;
    });

    test("only in a zip project, from the menu and the sign, and only by the user", async ({ page }) => {
        const facts = () => page.evaluate((names) => names.map((name) => {
            const command = window.zed!.getService("command");
            return [command.isUserOnly(name), command.isVisible(window.zed!.getService("editor").getActiveEditor().getSession(), command.lookup(name))];
        }), [SAVE, CONVERT]);
        await openProject(page, "scratch:");
        expect(await facts()).toEqual([[true, false], [true, false]]);
        await page.evaluate((names) => names.forEach((name) => {
            const edit = window.zed!.getService("editor").getActiveEditor();
            window.zed!.getService("command").exec(name, edit, edit.getSession());
        }), [SAVE, CONVERT]);
        await writeUserConfig(page, `{ preferences: { showMenus: true } }`);
        await stubDisk(page);
        await picker(page);
        await write(page, "/site.zip", [...ORIGINAL], "disk");
        await pickerEntry(page, "Zip File").click();
        await acknowledge(page);
        expect(await facts()).toEqual([[true, true], [true, true]]);
        const entry = async (name: string) => {
            await page.locator("#main-menu > ul > li > a", { hasText: "File" }).click();
            await page.locator("#main-menu").getByText(name, { exact: true }).click();
        };
        await entry("Save Zip…");
        await expect(heading(page)).toHaveText("Overwrite site.zip?");
        await page.keyboard.press("Escape");
        await entry("Convert to Local Folder…");
        await expect(heading(page)).toHaveText("Convert site.zip to a local folder");
        await page.keyboard.press("Escape");
        for (const [name, title] of [["Save Zip…", "Overwrite site.zip?"], ["Convert to Local Folder…", "Convert site.zip to a local folder"]] as const) {
            await indicator(page).click();
            await press(page, name);
            await expect(heading(page)).toHaveText(title);
            await page.keyboard.press("Escape");
            await expect(dialog(page)).toHaveCount(0);
        }
    });
});

test.describe("Convert to Local Folder", () => {
    const WITH_GIT: RawEntry[] = [...SITE, { name: ".git/config", data: "[core]" }, { name: "lib/.HG/hgrc", data: "[hooks]" }, { name: ".docker/x", data: "x" }];
    const project = (page: Page) => page.evaluate(async (id) => {
        const store = await (await navigator.storage.getDirectory()).getDirectoryHandle("zip-projects");
        const record = await (await (await store.getDirectoryHandle(id)).getFileHandle("project.json")).getFile();
        return record.text();
    }, projectId(page));

    async function openIt(page: Page, entries = WITH_GIT) {
        await withoutFilePicker(page);
        await stubPicker(page);
        await openPicker(page);
        await fromPicker(page, upload(entries));
        await acknowledge(page);
    }

    test("into an empty folder: an ordinary local project with the same files, but no .git", async ({ page }) => {
        await openIt(page);
        await edit(page, "/notes.txt", "two\n");
        const before = await project(page);
        await runCommand(page, CONVERT);
        await expect(dialog(page)).toContainText("4 files will be copied into it");
        await expect(dialog(page)).toContainText("Not copied, because settings in it can make programs such as Git run other programs");
        await expect(dialog(page).locator("li")).toHaveText([".git", "lib/.HG"]);
        await press(page, "Choose a folder…");
        await expect(heading(page)).toHaveText("site.zip is now in project");
        await expect(dialog(page)).toContainText("4 files were copied, and read back to check them.");
        await focused(page, "Keep the zip project");
        expect(await project(page)).toBe(before);
        await press(page, "Keep the zip project");
        await expect(page).toHaveURL(/url=local%3A/);
        await waitForProject(page);
        await expect.poll(() => fileList(page)).toEqual(["/.docker/x", "/index.html", "/js/a.js", "/notes.txt"]);
        await gotoFile(page, "/notes.txt");
        expect((await activeSession(page)).value).toBe("two\n");
        expect(await read(page, "/index.html")).toBe(SITE[0]!.data);
        expect(await read(page, "/.git/config")).toBeNull();
        expect(await read(page, "/lib/.HG/hgrc")).toBeNull();
        await edit(page, "/notes.txt", "three\n");
        expect(await read(page, "/notes.txt")).toBe("three\n");
        await expect(page.locator("#zip-status")).toHaveCount(0);
        // Every project joins the recent ones half a second after it has opened
        await expect.poll(() => page.evaluate(() => localStorage.recentProjects ?? "")).toContain("local:");
        await picker(page);
        await expect(pickerEntry(page, "project")).toHaveCount(1);
        await expect(pickerEntry(page, "site.zip")).toHaveText("site.zip (from a zip; changed, not saved to a zip)");
    });

    test("the zip project can be removed at the end", async ({ page }) => {
        await openIt(page, SITE);
        const id = projectId(page);
        await runCommand(page, CONVERT);
        await press(page, "Choose a folder…");
        await press(page, "Remove the zip project");
        await expect(page).toHaveURL(/url=local%3A/);
        await waitForProject(page);
        expect((await kept(page)).files.filter((path) => path.startsWith("zip-projects/"))).toEqual([]);
        expect(await page.evaluate((id) => JSON.stringify(localStorage).includes(id), id)).toBe(false);
        expect(await read(page, "/notes.txt")).toBe("one\n");
    });

    test("into a folder with files: says how many would be overwritten, and ends its trust", async ({ page }) => {
        await openIt(page, SITE);
        await write(page, "/notes.txt", "mine");
        await write(page, "/other.txt", "other");
        await runCommand(page, CONVERT);
        await press(page, "Choose a folder…");
        await expect(heading(page)).toHaveText("project is not empty");
        await expect(dialog(page)).toContainText("1 file in it would be overwritten, which cannot be undone:");
        await expect(dialog(page).locator("li")).toHaveText(["notes.txt"]);
        await focused(page, "Cancel");
        await press(page, "Cancel");
        await expect(dialog(page)).toHaveCount(0);
        expect(await read(page, "/notes.txt")).toBe("mine");
        expect(await read(page, "/index.html")).toBeNull();

        // A project that was opened and trusted before
        const zipAddress = page.url();
        await picker(page);
        await pickerEntry(page, "Local Folder").click();
        await waitForProject(page);
        const url = new URL(page.url()).searchParams.get("url")!;
        await page.evaluate((url) => localStorage.setItem("zedTrustedProjects", JSON.stringify({ [url]: true })), url);
        await page.goto(zipAddress);
        await waitForProject(page);
        await runCommand(page, CONVERT);
        await press(page, "Choose a folder…");
        await expect(dialog(page)).toContainText("That ends, because files from a zip come into it.");
        await press(page, "Overwrite 1 file");
        await press(page, "Keep the zip project");
        await expect(page).toHaveURL(new RegExp("url=" + encodeURIComponent(url)));
        await waitForProject(page);
        expect(await read(page, "/notes.txt")).toBe("one\n");
        expect(await read(page, "/other.txt")).toBe("other");
        expect(await page.evaluate(() => localStorage.zedTrustedProjects ?? "{}")).not.toContain(url);
    });

    test("a failure half way says what was copied, and the zip project is as it was", async ({ page, problems }) => {
        await openIt(page, SITE);
        const before = [await project(page), await kept(page)] as const;
        await page.evaluate(() => {
            const proto = FileSystemFileHandle.prototype as any;
            const real = proto.createWritable;
            proto.createWritable = async function (...values: unknown[]) {
                if (this.name === "notes.txt") {
                    throw new DOMException("The disk is full", "QuotaExceededError");
                }
                return real.apply(this, values);
            };
        });
        await runCommand(page, CONVERT);
        await press(page, "Choose a folder…");
        await expect(heading(page)).toHaveText("site.zip was not converted");
        await expect(dialog(page)).toContainText("notes.txt could not be written (The disk is full).");
        await expect(dialog(page)).toContainText("2 files of 3 had been copied into project and are still there.");
        await expect(dialog(page)).toContainText("The zip project is as it was.");
        await press(page, "Close");
        expect(await read(page, "/js/a.js")).toBe(SITE[1]!.data);
        expect(await read(page, "/notes.txt")).toBeNull();
        expect(page.url()).toContain("url=browser%3A");
        expect(await project(page)).toBe(before[0]);
        expect((await kept(page)).files.filter((path) => path.startsWith("zip-projects/"))).toEqual(before[1].files.filter((path) => path.startsWith("zip-projects/")));
        // A project joins the recent ones half a second after it was opened: until then there is no list
        // at all. Wait for the zip project's own entry, so that "no folder" is said of a list that exists
        await expect.poll(() => page.evaluate(() => localStorage.recentProjects ?? "")).toContain("browser:");
        expect(await page.evaluate(() => localStorage.recentProjects)).not.toContain("local:");
        expectError(problems, "Could not copy the browser project:");
    });

    test("Cancel while copying says what is there", async ({ page }) => {
        await openIt(page, SITE);
        await page.evaluate(() => {
            const proto = FileSystemFileHandle.prototype as any;
            const real = proto.createWritable;
            const hold = new Promise((resolve) => Object.assign(window, { goOn: resolve }));
            proto.createWritable = async function (...values: unknown[]) {
                if (this.name === "a.js") {
                    await hold;
                }
                return real.apply(this, values);
            };
        });
        await runCommand(page, CONVERT);
        await press(page, "Choose a folder…");
        await expect(page.locator("#zip-progress")).toContainText("Copying: 1 of 3 files");
        await press(page, "Cancel");
        await page.evaluate(() => (window as unknown as { goOn(): void }).goOn());
        await expect(dialog(page)).toContainText("2 files of 3 had been copied into project and are still there.");
        expect(await read(page, "/notes.txt")).toBeNull();
    });

    test("a browser that opens no folders says so", async ({ page }) => {
        await page.addInitScript(() => {
            delete window.showDirectoryPicker;
        });
        await openSiteZip(page);
        await runCommand(page, CONVERT);
        await expect(dialog(page)).toContainText("This browser cannot write into folders on your disk.");
    });
});

test("a zip whose project has changed: the project, a second one, or neither", async ({ page }) => {
    await openSiteZip(page);
    await edit(page, "/notes.txt", "two\n");
    const first = page.url();
    const { files } = await kept(page);
    await picker(page);
    await drop(page, [upload(SITE)]);
    await expect(dialog(page)).toContainText("It has been changed since: those changes are in the project and not in this zip.");
    await focused(page, "Open the project with your changes");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    expect((await kept(page)).files).toEqual(files);

    await drop(page, [upload(SITE)]);
    await press(page, "Open the project with your changes");
    await expect(page).toHaveURL(first);
    await waitForProject(page);
    expect((await kept(page)).files).toEqual(files);

    await picker(page);
    await drop(page, [upload(SITE)]);
    await press(page, "Open the zip again as a new project");
    await acknowledge(page);
    expect(page.url()).not.toBe(first);
    await gotoFile(page, "/notes.txt");
    expect((await activeSession(page)).value).toBe("one\n");
    await picker(page);
    const both = pickerEntry(page, "site.zip");
    await expect(both).toHaveCount(2);
    await expect(both.filter({ hasText: /^site\.zip \(from a zip; opened \d+ \w+ \d{4}, [\d:]{8}\)$/ })).toHaveCount(1);
    await expect(both.filter({ hasText: /^site\.zip \(from a zip; changed, not saved to a zip; opened .+\)$/ })).toHaveCount(1);

    // The one without changes is found now, without a question
    await drop(page, [upload(SITE)]);
    await expect(dialog(page)).toContainText("This zip is already unpacked in this browser");
});

test("a zip dropped on an open project: a question with both ways", async ({ page, context }) => {
    await openProject(page, "scratch:");
    const zip = upload(SITE);
    await drop(page, [zip]);
    await expect(heading(page)).toHaveText("What should happen with site.zip?");
    await focused(page, "Cancel");
    await press(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    expect(await kept(page)).toEqual(NOTHING);
    await expect(page.locator("#dialog")).toBeHidden();

    // As any other dropped file. A drop made by a script has no entries, so this one is given
    await page.evaluate(() => {
        DataTransferItem.prototype.webkitGetAsEntry = function () {
            const file = this.getAsFile()!;
            return { isFile: true, isDirectory: false, fullPath: "/" + file.name, file: (done: (file: File) => void) => done(file) } as unknown as FileSystemEntry;
        };
    });
    await drop(page, [zip]);
    await press(page, "Add the file to this project");
    const prompt = page.locator("#dialog");
    await expect(prompt).toContainText("Uploading files. Desired path prefix:");
    await prompt.getByText("OK", { exact: true }).click();
    await expect.poll(() => fileList(page)).toContain("/site.zip");
    const stored = await page.evaluate(() => window.zed!.getService("fs").readFile("/site.zip", true));
    expect(Buffer.from(stored as string, "latin1")).toEqual(zip.buffer);
    expect(await kept(page)).toEqual(NOTHING);

    await drop(page, [zip]);
    await press(page, "Open as a zip project");
    const [tab] = await Promise.all([context.waitForEvent("page"), press(page, "Open in a new tab")]);
    await acknowledge(tab);
});

for (const [answer, sentence] of [[true, "The browser has agreed to keep these files until this site's data is cleared."],
    [false, "The browser may remove these files by itself when the disk runs low, so save the zip."]] as const) {
    test(`the browser is asked once to keep the files, and its ${answer ? "yes" : "no"} is said`, async ({ page }) => {
        await withoutFilePicker(page);
        await page.addInitScript((answer) => {
            StorageManager.prototype.persist = async () => {
                localStorage.testAsked = (localStorage.testAsked || "") + "x";
                return answer;
            };
        }, answer);
        await openPicker(page);
        expect(await page.evaluate(() => localStorage.testAsked)).toBeUndefined();
        await fromPicker(page, upload(SITE));
        await expect(dialog(page)).toContainText(sentence);
        await acknowledge(page);
        await picker(page);
        await fromPicker(page, upload(EDITED));
        await expect(dialog(page)).toContainText(sentence);
        expect(await page.evaluate(() => localStorage.testAsked)).toBe("x");
    });
}

test("a zip that cannot fit is refused before anything is written", async ({ page }) => {
    await withoutFilePicker(page);
    await page.addInitScript(() => {
        StorageManager.prototype.estimate = async () => ({ quota: 1000, usage: 990 });
    });
    await openPicker(page);
    await fromPicker(page, upload(SITE));
    await expect(page.locator("#zip-result")).toContainText("The browser's private storage has no room for this project.");
    expect(await kept(page)).toEqual(NOTHING);
});
