import { readFileSync } from "node:fs";
import {
    test, expect, openPicker, pickerEntry, openProject, waitForProject, gotoFile,
    activeSession, waitForSave, runCommand
} from "./fixtures";

test("boots to the project picker", async ({ page }) => {
    await openPicker(page);
    for (const name of ["Scratch", "Local Folder", "Configuration", "Manual"]) {
        await expect(pickerEntry(page, name)).toBeVisible();
    }
    await expect(page.locator(".modal-view .version")).toHaveText(/^v\d+\.\d+\.\d+$/);
    // Nothing the web platform cannot do is offered
    for (const name of ["Local File(s)", "Zedd Folder", "Remote Folder", "Github Repository", "Dropbox Folder"]) {
        await expect(pickerEntry(page, name)).toHaveCount(0);
    }
    // Let the configchanged handlers finish
    await page.waitForTimeout(2000);

    // The first-run choice was saved: it is not asked again
    await page.reload();
    await expect(pickerEntry(page, "Scratch")).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(page.locator("#done")).toHaveCount(0);
});

test("booting makes no requests to other hosts", async ({ page, problems }) => {
    // The shipped configuration runs the package manager on "configchanged"
    await openPicker(page);
    await page.waitForTimeout(3000);
    expect(problems.external).toEqual([]);

    await openProject(page, "scratch:");
    // A shipped package is loaded, without having been downloaded
    await expect
        .poll(() => page.evaluate(() => Object.keys(window.zed!.getService("config").getModes())))
        .toContain("snippet-manager");
    await page.waitForTimeout(3000);
    expect(problems.external).toEqual([]);
});

test("the autoUpdatePackages preference turns the package update check on", async ({ page, problems }) => {
    await openProject(page, "config:");
    await page.evaluate(() => window.zed!.getService("config").setPreference("autoUpdatePackages", true));
    // A saved preference reaches the editor within a fraction of a second, so
    // the check starts without a reload. (Off by default: the test above.)
    await expect.poll(() => problems.external.length).toBeGreaterThan(0);

    await page.waitForTimeout(1000);
    for (const url of problems.external) {
        expect(url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/zedapp\//);
    }
    // These requests were asked for
    problems.external.length = 0;
});

test("opens the manual from the picker and shows its text", async ({ page }) => {
    await openPicker(page);
    const popup = page.waitForEvent("popup");
    await pickerEntry(page, "Manual").click();
    const manual = await popup;
    await waitForProject(manual);

    await gotoFile(manual, "/split.md");
    const expected = readFileSync("app/manual/split.md", "utf8");
    await expect.poll(() => activeSession(manual).then((s) => s.value)).toBe(expected);
    const heading = expected.split("\n")[0]!.trim();
    await expect(manual.locator("#editor0 .ace_content")).toContainText(heading);
});

test("scratch project: a new file persists across a reload", async ({ page }) => {
    await openPicker(page);
    await pickerEntry(page, "Scratch").click();
    await waitForProject(page);

    await gotoFile(page, "/notes.txt");
    await page.keyboard.type("remember the milk");
    await waitForSave(page);

    await page.reload();
    await waitForProject(page);
    // The session is restored from /.zedstate, and the file from storage
    await gotoFile(page, "/notes.txt");
    await expect.poll(() => activeSession(page).then((s) => s.value)).toBe("remember the milk");
    await expect(page.locator("#editor0 .ace_content")).toContainText("remember the milk");
});

test("leaving before auto-save warns and saves", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/unsaved.txt");
    await page.keyboard.type("typed just now");

    const dialog = page.waitForEvent("dialog");
    await page.close({ runBeforeUnload: true });
    const warning = await dialog;
    expect(warning.type()).toBe("beforeunload");
    await warning.dismiss();
    await waitForSave(page);
});

test("JavaScript mode loads and sandboxed commands return", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/code.js");
    await page.keyboard.insertText("function f(){return missingThing}");

    await expect.poll(() => activeSession(page).then((s) => s.mode)).toBe("javascript");
    // ACE's worker checks it
    await expect
        .poll(() => activeSession(page).then((s) => s.annotations.join("; ")), { timeout: 15_000 })
        .toContain("'missingThing' is not defined");

    await runCommand(page, "Tools:Beautify");
    await expect
        .poll(() => activeSession(page).then((s) => s.value), { timeout: 15_000 })
        .toBe("function f() {\n    return missingThing\n}");
});

test("highlighters named by the configuration load", async ({ page }) => {
    await openProject(page, "scratch:");
    const highlighter = () => page.evaluate(() => {
        const session = window.zed!.getService("editor").getActiveEditor().getSession();
        return session.getMode().$id as string;
    });

    await gotoFile(page, "/message.commit");
    await expect.poll(highlighter).toBe("mode/commit");

    await runCommand(page, "Tools:Zpm:Installed Packages");
    await expect.poll(highlighter).toBe("mode/zed_ui");
    await expect.poll(() => activeSession(page).then((s) => s.value)).toContain("Installed packages");
});

test("split view commands", async ({ page }) => {
    await openProject(page, "scratch:");
    const visibleEditors = page.locator(".ace_editor[id^=editor]:not(.editor-disabled)");
    await expect(visibleEditors).toHaveCount(1);

    await page.keyboard.press("Control+2");
    await expect(visibleEditors).toHaveCount(2);
    await page.keyboard.press("Control+3");
    await expect(visibleEditors).toHaveCount(3);
    await page.keyboard.press("Control+1");
    await expect(visibleEditors).toHaveCount(1);
});

test("markdown preview split renders in a sandboxed frame", async ({ page }) => {
    await openProject(page, "scratch:");
    await gotoFile(page, "/readme.md");
    await page.keyboard.insertText("# Preview heading");
    await expect.poll(() => activeSession(page).then((s) => s.mode)).toBe("markdown");

    await page.keyboard.press("Control+p");
    await expect(page.locator("#preview")).toHaveAttribute("sandbox", "allow-scripts");
    await expect(page.frameLocator("#preview").locator("h1")).toHaveText("Preview heading", { timeout: 15_000 });
});

test("configuration changes persist in browser storage", async ({ page }) => {
    await openProject(page, "config:");
    const fontSize = () => page.evaluate(() => window.zed!.getService("config").getPreference("fontSize") as number);
    await expect.poll(fontSize).toBe(12);

    await runCommand(page, "Configuration:Preferences:Increase Font Size");
    await expect.poll(fontSize).toBe(13);
    await gotoFile(page, "/user.json");
    await expect.poll(() => activeSession(page).then((s) => s.value)).toContain("fontSize: 13");

    await page.reload();
    await waitForProject(page);
    await expect.poll(fontSize).toBe(13);
});

test("refuses a ?url= for a remote project", async ({ page, problems }) => {
    await page.goto("/editor.html?url=" + encodeURIComponent("http://attacker.example/fs") + "&title=x");
    await expect(page.locator("body")).toContainText("Project not longer accessible");
    expect(problems.external.filter((url) => url.includes("attacker.example"))).toEqual([]);
});

test("a file of the site shown by itself, as version.json is, leaves the console clean", async ({ page, problems }) => {
    // The browser asks for the site's icon by its old fixed name then, once
    const answer = page.waitForEvent("console", { timeout: 2000 }).catch(() => null);
    await page.goto("/config/default.json");
    expect((await answer)?.text()).toBeUndefined();
    expect(problems.errors).toEqual([]);
    const icon = await page.request.get("/favicon.ico");
    expect(icon.status()).toBe(200);
    expect((await icon.body()).subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]));
});

test("a click on an entry's picture or its key opens it, as a click on its name does", async ({ page }) => {
    // The list's click handler looked for the entry on the very element that was hit: on the
    // picture or the key there was none, the click threw, and the list was dead until a reload
    await openPicker(page);
    await pickerEntry(page, "Scratch").locator("img").click();
    await waitForProject(page);
    expect(page.url()).toContain("url=scratch");
});
