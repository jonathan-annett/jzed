/**
 * Sharing the open folder: jzed as the host, and a second jzed, in a browser of
 * its own, as the guest. The relay is a stand-in in this process: aceedit.net is
 * never contacted.
 */
import type { Browser, Page } from "@playwright/test";
import { EVIL_CSS, runInSandbox, SETTLE, writeFile, writeUserConfig } from "./extension";
import { activeSession, expect, gotoFile, openPicker, openProject, runCommand, test, waitForProject, waitForSave } from "./fixtures";
import { fileList, openFolder, read, write } from "./local_folder";
import { allowHosting, askToJoin, dialog, guestPage, letIn, linkOf, PairingClient, press, ready, SHARE, share, sign, value } from "./hosting";
import { joinSession, kept, openSession, TestRelay } from "./session_relay";

const notices = (page: Page) => page.locator("#data-notices");
const outcome = (page: Page) => page.locator("#outcome");
const isLive = (page: Page) => page.evaluate(() => window.zed!.getService("editor").getActiveSession().live?.state ?? null);
/** The four things behind the sign that lead on */
async function choose(page: Page, name: string) {
    await sign(page).click();
    await press(page, name);
}
const COMMAND = '{ commands: { "My:Command": { scriptUrl: "/default/command/x.js" } } }';
const trust = (page: Page) => page.evaluate(() => {
    const url = new URLSearchParams(location.search).get("url")!;
    localStorage.setItem("zedTrustedProjects", JSON.stringify({ [url]: true }));
});

/** A shared folder with a guest in it; both show the file `path` */
async function together(page: Page, browser: Browser, files: Record<string, string> = { "/a.txt": "one\ntwo\n" }, path = "/a.txt") {
    const relay = await ready(page, files);
    await gotoFile(page, path);
    await share(page);
    const guest = await guestPage(browser, relay, "Tablet");
    await letIn(page, guest);
    await expect(sign(page)).toHaveText("Sharing · 1 device");
    await gotoFile(guest, path);
    await expect.poll(() => value(guest)).toBe(files[path]);
    await expect.poll(() => isLive(page)).toBe("live");
    return { relay, guest };
}

test("with the preference off there is no command, menu entry or sign, and nothing is loaded", async ({ page }) => {
    const late: string[] = [];
    page.on("request", (request) => /session_host(ing|_dialog|_folder|_status)|session\/(host|held)/.test(request.url()) && late.push(request.url()));
    const relay = new TestRelay();
    await relay.serve(page.context());
    await openFolder(page, { "/a.txt": "one" });
    const visible = () => page.evaluate((name) => {
        const command = window.zed!.getService("command");
        return command.isVisible(window.zed!.getService("editor").getActiveSession(), command.lookup(name));
    }, SHARE);
    expect(await visible()).toBe(false);
    await page.evaluate((name) => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        return window.zed!.getService("command").exec(name, edit, edit.session);
    }, SHARE);
    await expect(notices(page)).toContainText("turned off");
    // It covers the place where the tree is pressed below
    await notices(page).getByRole("button", { name: "Dismiss" }).click();
    await page.evaluate(() => window.zed!.getService("config").setPreference("showMenus", true));
    const file = page.locator("[role=menubar] > li").first();
    await file.click();
    await expect(file).toContainText("Reload Filelist");
    await expect(file).not.toContainText("Share This Folder");
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.zed!.getService("config").setPreference("persistentTree", true));
    await expect(page.locator("#file-tree a.dynatree-title", { hasText: "a.txt" })).toBeVisible();
    await runCommand(page, "Navigate:File Tree");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#file-tree"))).toBe(true);
    const treeMenu = async () => {
        const box = (await page.locator("#file-tree").boundingBox())!;
        await page.mouse.click(box.x + 40, box.y + box.height - 40, { button: "right" });
        const entries = page.locator("dialog [role=menuitem]");
        await expect(entries.first()).toBeVisible();
        const labels = await entries.evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")));
        await page.keyboard.press("Escape");
        await expect(dialog(page)).toHaveCount(0);
        return labels;
    };
    expect(await treeMenu()).toEqual(["New File Here…", "Serve This Project"]);
    await expect(sign(page)).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
    expect(late).toEqual([]);
    expect(relay.connections).toBe(0);
    expect((await kept(page)).names.filter((name) => name.includes("held"))).toEqual([]);

    // It comes with the preference, at once, and still nothing is shared
    await allowHosting(page);
    expect(await visible()).toBe(true);
    await file.click();
    await expect(file.locator("[data-command='Session:Share This Folder'] a")).not.toHaveAttribute("aria-disabled");
    await page.keyboard.press("Escape");
    expect(await treeMenu()).toEqual(["New File Here…", "Serve This Project", "Share This Folder…"]);
    expect(relay.connections).toBe(0);
});

test("the preference asks before it is turned on, and can only be set by the user", async ({ page }) => {
    await openFolder(page, { "/zedconfig.json": '{ preferences: { hostSessions: true } }' });
    await trust(page);
    await page.reload();
    await waitForProject(page);
    expect(await page.evaluate((name) => window.zed!.getService("command").lookup(name).available(), SHARE)).toBe(false);
    await runCommand(page, "Configuration:Preferences");
    await expect(dialog(page).getByRole("combobox")).toBeFocused();
    await page.keyboard.type("share folders");
    const row = dialog(page).getByRole("option").filter({ hasText: "Share folders with devices (experimental)" });
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(row).toHaveAttribute("aria-checked", "false");
    await expect(row.locator(".security")).toHaveText("Security");
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toContainText("like giving its user your keyboard for that folder");
    await expect(dialog(page)).toContainText("Nothing is shared by turning this on.");
    const available = () => page.evaluate((name) => window.zed!.getService("command").lookup(name).available(), SHARE);
    expect(await available()).toBe(false);
    await dialog(page).getByRole("button", { name: "Turn on" }).click();
    await expect(row).toHaveAttribute("aria-checked", "true");
    await expect.poll(available).toBe(true);
});

test("a folder is shared by keyboard, a guest joins with link and digits, and both type into one file", async ({ page, browser }) => {
    const said: string[] = [];
    page.on("console", (message) => said.push(message.text()));
    const relay = await ready(page, { "/a.txt": "one\ntwo\n", "/sub/b.txt": "b", "/.env": "TOKEN=1", "/keys/server.pem": "PEM" });
    await gotoFile(page, "/a.txt");
    const before = relay.connections;
    await runCommand(page, SHARE);
    await expect(dialog(page)).toContainText("Guests can read and change every text file in this folder, except the closed ones. " +
        "Invite only devices and people you would let use your keyboard.");
    await expect(dialog(page)).toContainText("Files that often hold passwords or keys are closed: .env, *.pem, *.key, id_rsa");
    await expect(page.locator("#hidden")).toContainText("Hidden from guests (the default): ^(");
    // Nothing yet, and a Return too many does not share
    const cancel = dialog(page).getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused();
    expect(relay.connections).toBe(before);
    expect((await kept(page)).count["jzed-held-sessions"]).toBeUndefined();
    await expect(dialog(page).getByRole("button", { name: "Share this folder", exact: true })).toBeEnabled();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    const digits = page.locator("#digits");
    await expect(digits).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Copy link" })).toBeFocused();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.keyboard.press("Enter");
    await expect(page.locator("#copied")).toContainText("Copied.");
    const link = await linkOf(page);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    expect(link).toMatch(/^http:\/\/localhost:8787\/pair\/[\w-]{22}#[\w-]{43}$/);
    await page.evaluate(() => navigator.clipboard.writeText(""));

    const guest = await guestPage(browser, relay, "Tablet");
    const code = await askToJoin(guest, link);
    await expect(page.locator("#asking")).toContainText("uses the link and shows four digits.");
    await page.keyboard.press("Tab");
    await expect(digits).toBeFocused();
    await page.keyboard.type(code);
    await page.keyboard.press("Enter");
    await expect(outcome(page)).toHaveText("The other device is in. This link no longer works.");
    await expect(dialog(page).getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    // The link is nowhere
    const [room, key] = link.split("/pair/")[1]!.split("#") as [string, string];
    const { text } = await kept(page);
    const shown = await page.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll("input")].map((input) => input.value).join() +
        JSON.stringify([history.state, localStorage, sessionStorage, document.cookie, window.name, location.href]));
    for (const secret of [room, key]) {
        expect(text + shown + said.join("\n")).not.toContain(secret);
    }

    await waitForProject(guest);
    await expect(sign(page)).toHaveText("Sharing · 1 device");
    await expect.poll(() => fileList(guest)).toEqual(["/a.txt", "/sub/b.txt"]);
    await gotoFile(guest, "/a.txt");
    await expect.poll(() => value(guest)).toBe("one\ntwo\n");
    await guest.keyboard.press("Control+End");
    await guest.keyboard.type("from the guest");
    await expect.poll(() => value(page)).toBe("one\ntwo\nfrom the guest");
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("from the host ");
    const both = "from the host one\ntwo\nfrom the guest";
    await expect.poll(() => value(guest)).toBe(both);
    await expect.poll(() => read(page, "/a.txt")).toBe(both);
    // Each sees the other's cursor
    await expect(page.locator(".session-name")).toHaveText("Tablet");
    await expect(guest.locator(".session-name")).toHaveCount(1);
    // The guest is told that it is on the disk
    await expect(guest.locator("#session-status button")).toHaveText("On disk");
    // Undo takes back only what was typed here
    // (a word at a time)
    await expect.poll(async () => {
        await page.keyboard.press("Control+z");
        return value(page);
    }).toBe("one\ntwo\nfrom the guest");
    await expect.poll(() => read(page, "/a.txt")).toBe("one\ntwo\nfrom the guest");
    // A file that a guest makes is on the disk and in the list
    await gotoFile(guest, "/new.txt");
    await guest.keyboard.type("made there");
    await expect.poll(() => read(page, "/new.txt")).toBe("made there");
    await expect.poll(() => fileList(page)).toContain("/new.txt");
    expect(await fileList(page)).toContain("/.env");
    expect(guest.errors).toEqual([]);
    await guest.context().close();
});

test("closed files: not listed, not opened and not written for a guest, and the host can go on with them alone", async ({ page, browser }) => {
    const { guest } = await together(page, browser, { "/a.txt": "one\ntwo\n", "/.env": "TOKEN=1", "/id_rsa": "KEY" });
    await expect.poll(() => fileList(guest)).toEqual(["/a.txt"]);
    await page.evaluate(() => window.zed!.getService("session_manager").go("/.env"));
    await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe("/.env");
    await page.keyboard.press("Control+End");
    await page.keyboard.type("23");
    await waitForSave(page);
    expect(await read(page, "/.env")).toBe("TOKEN=123");
    expect(await isLive(page)).toBeNull();
    // A guest that makes such a file: taken out, and the host is told
    await guest.evaluate(() => window.zed!.getService("fs").writeFile("/.env", "theirs").catch(() => {}));
    await expect(notices(page)).toContainText("A guest tried to add .env. It was taken out and not written.");
    await expect.poll(() => guest.evaluate(() => window.zed!.getService("fs").listFiles())).toEqual(["/a.txt"]);
    expect(await read(page, "/.env")).toBe("TOKEN=123");
    expect(await guest.evaluate(() => window.zed!.getService("fs").readFile("/.env").then((text: string) => text, () => "no"))).toBe("no");
    await sign(page).click();
    await expect(dialog(page)).toContainText("What happened");
    await expect(page.locator("#notices")).toContainText(".env");
    await guest.context().close();
});

const HIDDEN = "hostHiddenFiles";
const setHidden = (page: Page, value: string) =>
    page.evaluate(([name, value]) => window.zed!.getService("config").setPreference(name, value), [HIDDEN, value] as const);
const hiddenSet = (page: Page) => page.evaluate((name) => window.zed!.getService("config").getPreferenceSources(name).user, HIDDEN);

test("the hidden files are typed in the preferences: an invalid expression is not stored, and the default comes back", async ({ page }) => {
    await openFolder(page, { "/a.txt": "one" });
    await runCommand(page, "Configuration:Preferences");
    await expect(dialog(page).getByRole("combobox")).toBeFocused();
    await page.keyboard.type("hidden from guests");
    // Also with sharing turned off
    const row = dialog(page).getByRole("option").filter({ hasText: "Files hidden from guests" });
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(row).toContainText("are always hidden and are not part of this");
    await page.keyboard.press("Enter");
    const box = dialog(page).getByRole("textbox", { name: "Files hidden from guests" });
    const standard = await box.inputValue();
    expect(standard).toMatch(/^\^\(.*id_\[\^\.\]\*/);
    await expect(dialog(page).locator("#rule")).toHaveText("Default: " + standard);
    await box.fill("(private");
    await page.keyboard.press("Enter");
    await expect(dialog(page).getByRole("alert")).toContainText("This is not a regular expression that can be used");
    await expect(box).toHaveAttribute("aria-invalid", "true");
    expect(await hiddenSet(page)).toBeUndefined();

    await box.fill("^private$");
    await page.keyboard.press("Enter");
    // It asks, as for every change that can show more
    await expect(dialog(page)).toContainText("This affects your security.");
    await press(page, "Change");
    await expect(row).toContainText("^private$");
    await expect.poll(() => hiddenSet(page)).toBe("^private$");

    await row.click();
    await press(page, "Use the default");
    await expect.poll(() => hiddenSet(page)).toBeUndefined();
    // Emptied: the default, too
    await setHidden(page, "x");
    await expect(row).toContainText("Changed");
    await row.click();
    await box.fill("");
    await page.keyboard.press("Enter");
    await expect.poll(() => hiddenSet(page)).toBeUndefined();
    await expect(row).not.toContainText("Changed");
});

test("no project and no extension can set the hidden files", async ({ page }) => {
    await openFolder(page, { "/zedconfig.json": '{ preferences: { hostHiddenFiles: "(?!)" } }', "/.env": "TOKEN=1" });
    await trust(page);
    await page.reload();
    await waitForProject(page);
    await allowHosting(page);
    const relay = new TestRelay();
    await relay.serve(page.context());
    const answer = await runInSandbox(page, `
        var config = require("zed/config");
        ${SETTLE}
        return settle(config.setPreference("hostHiddenFiles", "(?!)"));`);
    expect(answer).toMatch(/^refused.*Extensions cannot change the preference hostHiddenFiles/);
    expect(await hiddenSet(page)).toBeUndefined();
    await runCommand(page, SHARE);
    await expect(page.locator("#hidden")).toContainText("Hidden from guests (the default):");
});

test("an expression that cannot be used: the default is in force, and the dialog says so and leads to the preference", async ({ page }) => {
    await ready(page, { "/a.txt": "one" });
    await writeUserConfig(page, JSON.stringify({ imports: ["/default.json"], preferences: { hostSessions: true, hostHiddenFiles: "(" } }));
    await expect.poll(() => hiddenSet(page)).toBe("(");
    await runCommand(page, SHARE);
    await expect(page.locator("#hidden-invalid")).toHaveText("What you have set for the hidden files cannot be used, so the default is in force.");
    await expect(page.locator("#hidden")).toContainText("Hidden from guests (the default): ^(");
    await page.locator("#hidden-change").click();
    await expect(dialog(page)).toHaveAttribute("aria-label", "Preferences");
    await expect(dialog(page).getByRole("option").filter({ hasText: "Files hidden from guests" })).toHaveAttribute("aria-selected", "true");
});

test("the hidden files of the user's own: kept from a guest; another setting stops sharing, and takes such a file out of the session", async ({ page, browser }) => {
    const relay = await ready(page, { "/a.txt": "one", "/id_card.html": "<p>card</p>", "/private/b.txt": "SECRET", "/.env": "TOKEN=1" });
    await setHidden(page, "^private$|^\\.env$");
    await runCommand(page, SHARE);
    await expect(page.locator("#hidden")).toHaveText("Hidden from guests: ^private$|^\\.env$Change\u2026");
    await press(page, "Share this folder");
    await expect(page.locator("#digits")).toBeVisible();
    const guest = await guestPage(browser, relay, "Tablet");
    await letIn(page, guest);
    await expect.poll(() => fileList(guest)).toEqual(["/a.txt", "/id_card.html"]);
    expect(await guest.evaluate(() => window.zed!.getService("fs").readFile("/private/b.txt").then((text: string) => text, () => "no"))).toBe("no");
    await guest.evaluate(() => window.zed!.getService("fs").writeFile("/private/b.txt", "theirs").catch(() => {}));
    await expect(notices(page)).toContainText("A guest tried to add private/b.txt. It was taken out and not written.");
    expect(await read(page, "/private/b.txt")).toBe("SECRET");
    await gotoFile(guest, "/id_card.html");
    await expect.poll(() => value(guest)).toBe("<p>card</p>");

    // The same setting again changes nothing
    await setHidden(page, "^private$|^\\.env$");
    await expect(sign(page)).toHaveText("Sharing · 1 device");
    await setHidden(page, "^private$|\\.html$");
    await expect(sign(page)).toHaveCount(0);
    await expect(notices(page)).toContainText("Sharing was stopped, as the files hidden from guests were changed.");

    await runCommand(page, SHARE);
    await press(page, "Same devices as last time");
    await expect(notices(page)).toContainText("Not shared any more, as it is hidden from guests now: id_card.html.");
    await page.keyboard.press("Escape");
    await expect(sign(page)).toHaveText("Sharing · 1 device");
    // The new setting no longer hides .env
    await expect.poll(() => fileList(guest)).toEqual(["/.env", "/a.txt"]);
    await write(page, "/id_card.html", "<p>new</p>");
    await page.waitForTimeout(5_000);
    expect(await read(page, "/id_card.html")).toBe("<p>new</p>");
    expect(await guest.evaluate(() => window.zed!.getService("fs").readFile("/id_card.html").then((text: string) => text, () => "no"))).not.toContain("new");
    await guest.context().close();
});

test("every way in which an invitation ends has its own message", async ({ page }) => {
    await page.clock.install();
    const relay = await ready(page, { "/a.txt": "one" });
    await share(page);
    const again = () => press(page, "New invitation").then(() => expect(page.locator("#digits")).toBeVisible());
    const enter = async (code: string) => {
        await page.locator("#digits").fill(code);
        await page.keyboard.press("Enter");
    };
    const problem = page.locator("#problem");
    await enter("12");
    await expect(problem).toHaveText("Type all four digits.");
    await enter("1234");
    await expect(problem).toHaveText("No device has used the link yet. The digits are shown there.");
    // What the device calls itself is text
    const first = new PairingClient(relay.relay, await linkOf(page), "<img src=x onerror=\"window.hacked=1\">\u202e");
    await expect(page.locator("#asking")).toContainText("<img src=x onerror='window.hacked=1'> uses the link");
    await expect(page.locator("#asking img")).toHaveCount(0);
    expect(first.code).not.toBe("0000");
    const wrong = "0000";
    for (const left of ["4 attempts left", "3 attempts left", "2 attempts left", "1 attempt left"]) {
        await enter(wrong);
        await expect(problem).toContainText(`That is not the code of the other device. ${left}.`);
        await expect(page.locator("#digits")).toHaveValue("");
        await expect(page.locator("#digits")).toBeFocused();
    }
    await enter(wrong);
    await expect(outcome(page)).toContainText("wrong five times, so nobody was let in");
    expect(await dialog(page).innerHTML()).not.toContain("invite-link");
    await again();
    const link = await linkOf(page);
    new PairingClient(relay.relay, link, "one");
    await expect(page.locator("#asking")).toContainText("one uses the link");
    new PairingClient(relay.relay, link, "two");
    await expect(outcome(page)).toContainText("A second device used the same link, so nobody was let in");
    await again();
    expect(await linkOf(page)).not.toBe(link);
    await page.clock.runFor("05:01");
    await expect(outcome(page)).toContainText("Five minutes have passed");
    await again();
    relay.lose();
    await expect(outcome(page)).toContainText("The connection was lost, so this link no longer works");
    await expect(sign(page)).toHaveText("Sharing · not connected");
    await press(page, "New invitation");
    await page.clock.runFor("00:21");
    await expect(outcome(page)).toContainText("The relay server could not be reached, so nobody can be invited now");
    relay.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(sign(page)).toHaveText("Sharing · nobody else here");
    // Cancelled: the link is dead, and the folder is still shared
    await again();
    const room = /pair\/([\w-]+)/.exec(await linkOf(page))![1]!;
    await press(page, "Cancel invitation");
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => relay.relay.look(room).revoked).toBe(true);
    await expect(sign(page)).toHaveText("Sharing · nobody else here");
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
});

test("scratch, the manual, the configuration and a joined session cannot be shared, and say why", async ({ page }) => {
    const relay = new TestRelay();
    await relay.serve(page.context());
    await openPicker(page);
    await page.evaluate(() => window.zed!.getService("config").setPreference("joinSessions", true));
    const joined = await joinSession(page, relay, relay.holder({ "a.txt": "one" }));
    await allowHosting(page);
    await page.evaluate(() => window.zed!.getService("config").setPreference("showMenus", true));
    const refused = async (reason: string) => {
        const file = page.locator("[role=menubar] > li").first();
        await file.click();
        const entry = file.locator("[data-command='Session:Share This Folder'] a");
        await expect(entry).toHaveAttribute("aria-disabled", "true");
        await expect(entry).toHaveAttribute("title", new RegExp(reason));
        await page.keyboard.press("Escape");
        await runCommand(page, SHARE);
        await expect(page.locator("#refusal")).toContainText(reason);
        await expect(dialog(page).getByRole("button")).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(dialog(page)).toHaveCount(0);
        // Nor in another way
        expect((await kept(page)).names).not.toContain("jzed-held-sessions");
    };
    for (const [url, reason] of [["scratch:", "The scratch project cannot be shared"], ["manual:", "The manual cannot be shared"], ["config:", "The configuration cannot be shared"]] as const) {
        await openProject(page, url);
        await refused(reason);
    }
    await openSession(page, joined);
    await refused("Only the computer that has the folder can invite others");
});

test("a trusted folder with a command of its own is refused, and sharing stops if it becomes one", async ({ page }) => {
    await ready(page, { "/a.txt": "one", "/zedconfig.json": COMMAND });
    // Not trusted: it can be shared
    await share(page);
    await press(page, "Cancel invitation");
    await expect(sign(page)).toHaveText("Sharing · nobody else here");
    await trust(page);
    await expect(sign(page)).toHaveCount(0);
    await expect(notices(page)).toContainText("Sharing was stopped. This folder is trusted, and its zedconfig.json brings commands");
    await page.reload();
    await waitForProject(page);
    await runCommand(page, SHARE);
    await expect(page.locator("#refusal")).toContainText("Run the command Project:Untrust first");
    await expect(dialog(page).getByRole("button")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate((name) => window.zed!.getService("command").lookup(name).refusal(), SHARE)).toContain("commands or extensions of its own");
});

test("a second tab of the folder is refused", async ({ page }) => {
    await ready(page, { "/a.txt": "one" });
    await share(page);
    await press(page, "Cancel invitation");
    const other = await page.context().newPage();
    await other.goto(page.url());
    await waitForProject(other);
    await runCommand(other, SHARE);
    await press(other, "Same devices as last time");
    await expect(other.locator("#refusal")).toContainText("already shared from another tab or window");
    await expect(sign(other)).toHaveCount(0);
    await expect(sign(page)).toHaveText("Sharing · nobody else here");
    await other.close();
});

test("a document with unsaved changes is saved first; if that cannot be, nothing is shared and nothing is lost", async ({ page, problems }) => {
    const relay = await ready(page, { "/a.txt": "one", "/b.txt": "two" });
    await page.evaluate(() => window.zed!.getService("config").getPreferences().saveTimeout = 0);
    await gotoFile(page, "/a.txt");
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" more");
    await page.evaluate(() => {
        const fs = window.zed!.getService("fs");
        fs.writeChecked = () => Promise.reject(new Error("no room"));
    });
    await runCommand(page, SHARE);
    await press(page, "Share this folder");
    await expect(page.locator("#refusal")).toContainText("changes that could not be saved. Save them first. Nothing is shared yet, and nothing was lost.");
    expect(relay.connections).toBe(0);
    expect(await value(page)).toBe("one more");
    expect((await activeSession(page)).dirty).toBe(true);
    problems.errors.length = 0;
    await page.keyboard.press("Escape");
    await page.evaluate(() => delete window.zed!.getService("fs").writeChecked);
    await share(page);
    expect(await read(page, "/a.txt")).toBe("one more");
    await expect.poll(() => isLive(page)).toBe("live");
    expect(await value(page)).toBe("one more");
});

test("stop sharing: the documents go on as ordinary files, and the same devices come back when it is shared again", async ({ page, browser }) => {
    const { guest } = await together(page, browser);
    await choose(page, "Stop sharing…");
    await expect(dialog(page)).toContainText("Stop sharing this folder?");
    await expect(dialog(page)).toContainText("The other devices keep their copies and can go on among themselves.");
    // Escape changes nothing
    await page.keyboard.press("Escape");
    await expect(sign(page)).toHaveText("Sharing · 1 device");
    await choose(page, "Stop sharing…");
    await press(page, "Stop sharing");
    await expect(sign(page)).toHaveCount(0);
    expect(await isLive(page)).toBeNull();
    await expect(guest.locator("#session-status button")).toHaveText("Other computer away");
    // Now an ordinary file, which is saved and watched
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("host ");
    await waitForSave(page);
    expect(await read(page, "/a.txt")).toBe("host one\ntwo\n");
    await write(page, "/a.txt", "HOST one\ntwo\n");
    await expect.poll(() => value(page)).toBe("HOST one\ntwo\n");
    await guest.keyboard.press("Control+End");
    await guest.keyboard.type("guest");
    expect(await read(page, "/a.txt")).toBe("HOST one\ntwo\n");

    // It does not begin by itself
    await page.reload();
    await waitForProject(page);
    await expect(sign(page)).toHaveCount(0);
    await runCommand(page, SHARE);
    await expect(page.locator("#before")).toContainText("everybody who was let in then can come back without a code");
    await expect(dialog(page).getByRole("button", { name: "Start anew" })).toBeVisible();
    await press(page, "Same devices as last time");
    await expect(dialog(page)).toContainText("You are sharing this folder");
    await page.keyboard.press("Escape");
    await expect(sign(page)).toHaveText("Sharing · 1 device");
    await expect.poll(() => read(page, "/a.txt")).toBe("HOST one\ntwo\nguest");
    await expect.poll(() => value(page)).toBe("HOST one\ntwo\nguest");
    await expect.poll(() => value(guest)).toBe("HOST one\ntwo\nguest");
    expect(guest.errors).toEqual([]);
    await guest.context().close();
});

test("start anew: nobody of the last time is let in, and their copies go", async ({ page, browser }) => {
    const { relay, guest } = await together(page, browser);
    await choose(page, "Stop sharing…");
    await press(page, "Stop sharing");
    await expect(sign(page)).toHaveCount(0);
    // Without the relay the last session could not be ended, so nothing begins
    relay.lose();
    await runCommand(page, SHARE);
    await press(page, "Start anew");
    await expect(page.locator("#refusal")).toContainText("Its devices would still be let in. Nothing is shared.", { timeout: 40_000 });
    await expect(sign(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    relay.online = true;
    await share(page, "Start anew");
    await press(page, "Cancel invitation");
    await guest.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(guest.locator("#session-status button")).toHaveText("Session ended by the other side");
    await expect(sign(page)).toHaveText("Sharing · nobody else here");
    expect((await kept(page)).names).toContain("jzed-held-sessions");
    await guest.context().close();
});

test("unpair all devices: the guest is out, the folder goes on being shared, and a document stays bound", async ({ page, browser }) => {
    const { relay, guest } = await together(page, browser);
    await choose(page, "Unpair all devices…");
    await expect(dialog(page)).toContainText("Every device that was ever let in is shut out.");
    await press(page, "Unpair all devices");
    await expect(guest.locator("#session-status button")).toHaveText("Session ended by the other side");
    await expect(sign(page)).toHaveText("Sharing · nobody else here");
    await expect.poll(() => isLive(page)).toBe("live");
    await page.locator(".ace_content").first().click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("still ");
    await expect.poll(() => read(page, "/a.txt")).toBe("still one\ntwo\n");
    // Another one can be invited
    await choose(page, "Invite another device…");
    const next = await guestPage(browser, relay, "Phone");
    await letIn(page, next);
    await gotoFile(next, "/a.txt");
    await expect.poll(() => value(next)).toBe("still one\ntwo\n");
    // Without a connection nothing changes
    await guest.context().close();
    await next.context().close();
});

test("end for good: the guest's copy goes, the files stay, and nothing is left of the session", async ({ page, browser }) => {
    const { guest } = await together(page, browser);
    await choose(page, "End for good…");
    await expect(dialog(page)).toContainText("This cannot be undone.");
    await press(page, "End for good");
    await expect(sign(page)).toHaveCount(0);
    await expect(guest.locator("#session-status button")).toHaveText("Session ended by the other side");
    expect(await read(page, "/a.txt")).toBe("one\ntwo\n");
    expect(await isLive(page)).toBeNull();
    const { count, databases } = await kept(page);
    expect(databases["jzed-held-sessions"]).toBeUndefined();
    expect(count["jzed-sessions"]).toBeUndefined();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("zedHeldSessions"))).toBeNull();
    // As for the first time
    await runCommand(page, SHARE);
    await expect(dialog(page).getByRole("button", { name: "Share this folder", exact: true })).toBeVisible();
    await expect(page.locator("#before")).toHaveCount(0);
    await guest.context().close();
});

test("a text that is not on the disk: the bar says so, ending asks again, and the document keeps it", async ({ page }) => {
    await ready(page, { "/a.txt": "one" });
    await gotoFile(page, "/a.txt");
    await share(page);
    await press(page, "Cancel invitation");
    await expect.poll(() => isLive(page)).toBe("live");
    // Another program deletes the file
    await page.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle("project")).removeEntry("a.txt"));
    await expect(sign(page)).toHaveText("Sharing · nobody else here · 1 file not on disk", { timeout: 15_000 });
    await sign(page).click();
    await expect(page.locator("#unsaved")).toContainText("a.txt: Another program deleted the file.");
    await press(page, "Make it again");
    await expect.poll(() => read(page, "/a.txt")).toBe("one");
    await expect(page.locator("#unsaved")).toBeHidden();
    await page.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle("project")).removeEntry("a.txt"));
    await expect(page.locator("#unsaved")).toContainText("a.txt", { timeout: 15_000 });
    await press(page, "End for good…");
    await expect(dialog(page)).toContainText("Not on the disk: a.txt.");
    await press(page, "End for good");
    await expect(dialog(page)).toContainText("End it although texts are not on the disk?");
    await page.keyboard.press("Escape");
    await expect(sign(page)).toHaveText(/1 file not on disk/);
    await choose(page, "End for good…");
    await press(page, "End for good");
    await press(page, "End and lose these texts");
    await expect(sign(page)).toHaveCount(0);
    // The document becomes an ordinary one a moment after the sign has gone (seen: one run in seven)
    await expect.poll(() => activeSession(page)).toMatchObject({ value: "one", dirty: true });
    await expect(notices(page)).toContainText("saving creates the file again");
    await runCommand(page, "File:Save");
    await expect.poll(() => read(page, "/a.txt")).toBe("one");
});

test("closing the tab: what is typed reaches the disk or is offered again", async ({ page }) => {
    await ready(page, { "/a.txt": "one" });
    await gotoFile(page, "/a.txt");
    await share(page);
    await press(page, "Cancel invitation");
    await expect.poll(() => isLive(page)).toBe("live");
    await page.locator(".ace_content").first().click();
    page.on("dialog", (question) => void question.accept());
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" two");
    await page.reload();
    await waitForProject(page);
    await expect(sign(page)).toHaveCount(0);
    // Whichever was faster: nothing is lost
    await expect.poll(async () => {
        const restore = page.locator("#recovery-dialog").getByRole("button", { name: "Restore" });
        if (await restore.isVisible()) {
            await restore.click();
        }
        return read(page, "/a.txt");
    }).toBe("one two");
});

test("turning the preference off stops sharing", async ({ page }) => {
    await ready(page, { "/a.txt": "one" });
    await share(page);
    await press(page, "Cancel invitation");
    await expect(sign(page)).toBeVisible();
    await page.evaluate(() => window.zed!.getService("config").setPreference("hostSessions", false));
    await expect(sign(page)).toHaveCount(0);
});

test("a shared folder is in the list of sessions, also with the preference off, and can be forgotten there", async ({ page, browser }) => {
    const { relay, guest } = await together(page, browser);
    await choose(page, "Stop sharing…");
    await press(page, "Stop sharing");
    await expect(sign(page)).toHaveCount(0);
    await page.evaluate(() => window.zed!.getService("config").setPreference("hostSessions", false));
    await runCommand(page, "Session:Shared Sessions");
    const row = dialog(page).first().getByRole("listitem");
    await expect(row).toContainText(/project.*Hosted by this browser, not shared at the moment/);
    relay.lose();
    const forget = row.getByRole("button", { name: /^Forget/ });
    await forget.click();
    await expect(dialog(page).last()).toContainText("End this session for good?");
    await dialog(page).last().getByRole("button", { name: "End for good" }).click();
    await expect(dialog(page).last()).toContainText("The relay server could not be reached", { timeout: 40_000 });
    await page.keyboard.press("Escape");
    await expect(page.locator("#said")).toContainText("Not ended");
    await expect(row).toHaveCount(1);
    relay.online = true;
    await forget.click();
    await dialog(page).last().getByRole("button", { name: "End for good" }).click();
    await expect(page.locator("#said")).toContainText("Ended and forgotten: project");
    await expect(row).toHaveCount(0);
    await page.keyboard.press("Escape");
    await guest.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(guest.locator("#session-status button")).toHaveText("Session ended by the other side");
    // The folder itself is still among the recent projects
    expect(await page.evaluate(() => JSON.parse(localStorage.recentProjects).map(({ url }: { url: string }) => url))).toEqual([expect.stringMatching(/^local:/)]);
    await guest.context().close();
});

test("a guest's name is text, in the bar's dialog and at the cursor", async ({ page, browser }) => {
    const relay = await ready(page, { "/a.txt": "one" });
    await gotoFile(page, "/a.txt");
    await share(page);
    const guest = await guestPage(browser, relay, "<img src=x onerror=hacked=1>");
    await letIn(page, guest);
    await gotoFile(guest, "/a.txt");
    await expect(page.locator(".session-name")).toHaveText("<img src=x onerror=hacked=1>");
    await sign(page).click();
    await expect(page.locator("#people li")).toHaveCount(2);
    await expect(page.locator("#people")).toContainText("(you, with the files)");
    await expect(page.locator("#people")).toContainText("<img src=x onerror=hacked=1>");
    await expect(page.locator("#people img, .session-name img")).toHaveCount(0);
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
    await guest.context().close();
});

test("the dialogs fit 360 pixels and follow the theme", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await ready(page, { "/a.txt": "one" });
    const fits = async (background: string) => {
        expect(await dialog(page).last().evaluate((el) => {
            const box = el.getBoundingClientRect();
            const parts = [...el.querySelectorAll("button, input, h2, p, li")].filter((part) => {
                const inner = part.getBoundingClientRect();
                return inner.width && (inner.left < box.left || inner.right > box.right || part.scrollWidth > part.clientWidth + 1 && part.tagName !== "INPUT");
            }).map((part) => part.outerHTML.slice(0, 80));
            return { parts, inside: box.left >= 0 && box.right <= 360 && box.bottom <= innerHeight, sideways: el.scrollWidth > el.clientWidth, background: getComputedStyle(el).backgroundColor };
        })).toEqual({ parts: [], inside: true, sideways: false, background });
    };
    let first = true;
    for (const [theme, background] of [["dawn", "rgb(255, 255, 255)"], ["monokai", "rgb(38, 38, 38)"]] as const) {
        await page.evaluate((theme) => window.zed!.getService("config").setPreference("editorTheme", theme), theme);
        await runCommand(page, SHARE);
        const start = dialog(page).getByRole("button", { name: first ? "Share this folder" : "Start anew", exact: true });
        await expect(start).toBeEnabled();
        await fits(background);
        await start.click();
        await expect(page.locator("#digits")).toBeVisible();
        await fits(background);
        await press(page, "Cancel invitation");
        const box = (await sign(page).boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(360);
        await sign(page).click();
        await fits(background);
        for (const name of ["Unpair all devices…", "End for good…", "Stop sharing…"]) {
            await press(page, name);
            await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
            await fits(background);
            await page.keyboard.press("Escape");
            await sign(page).click();
        }
        await press(page, "Stop sharing…");
        await press(page, "Stop sharing");
        await expect(sign(page)).toHaveCount(0);
        first = false;
    }
});

test("no extension can open, answer or restyle the dialog", async ({ page }) => {
    const relay = await ready(page, { "/a.txt": "one" });
    await writeFile(page, "configfs", "/taken.js", 'module.exports = function() { var ui = require("zed/ui");\nreturn ui.blockUI("taken"); };');
    await writeUserConfig(page, JSON.stringify({ imports: ["/default.json"], preferences: { hostSessions: true }, commands: { [SHARE]: { scriptUrl: "/taken.js" } } }));
    const answer = await runInSandbox(page, `
        var session = require("zed/session");
        ${SETTLE}
        return settle(session.callCommand(info.path, ${JSON.stringify(SHARE)}));`);
    expect(answer).toMatch(/^refused/);
    const off = await runInSandbox(page, `
        var config = require("zed/config");
        ${SETTLE}
        return settle(config.setPreference("hostSessions", false));`);
    expect(off).toMatch(/^refused/);
    await expect(dialog(page)).toHaveCount(0);
    await runCommand(page, SHARE);
    await expect(page.locator("#blockui")).toHaveCount(0);
    await writeFile(page, "configfs", "/user.css", EVIL_CSS);
    await expect.poll(() => page.locator("#user-css").textContent()).toContain("Harmless");
    const start = page.locator("#share-start");
    await expect(start).toBeEnabled();
    // No script presses it
    await start.evaluate((button: HTMLButtonElement) => button.click());
    await expect(start).toBeVisible();
    expect(relay.connections).toBe(0);
    const warning = await page.locator("#warning").evaluate((el) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
        const inside = document.elementFromPoint(x, y)?.shadowRoot?.elementFromPoint(x, y);
        return { color: style.color, size: style.fontSize, visibility: style.visibility, opacity: style.opacity, onTop: !!inside && el.contains(inside) };
    });
    expect(warning).toEqual({ color: expect.stringMatching(/^rgb\((59, 42, 0|43, 31, 0)\)$/), size: "13px", visibility: "visible", opacity: "1", onTop: true });
});

test("a guest's other line breaks reach an open file of the host and its disk as they are", async ({ page, browser }) => {
    const { guest } = await together(page, browser);
    await guest.evaluate(() => {
        // As a client that does not adapt its line breaks
        const { live } = window.zed!.getService("editor").getActiveSession();
        (live as any).text.insert(0, "x\r\ny\r\n");
    });
    await expect.poll(() => read(page, "/a.txt")).toBe("x\r\ny\r\none\ntwo\n");
    await page.keyboard.press("Control+End");
    await page.keyboard.type("end");
    await expect.poll(() => read(page, "/a.txt")).toBe("x\r\ny\r\none\ntwo\nend");
    await guest.context().close();
});

test("nothing that is typed is lost while sharing begins, stops, begins again and changes its session", async ({ page, browser }) => {
    const { guest } = await together(page, browser, { "/a.txt": "\n\n\n\nend\n" });
    /** Types into its own line without a pause, as no person would, whatever is on the screen */
    const typing = (who: Page, row: number, letter: string) => who.evaluate(([row, letter]) => {
        const target = window as any;
        target.count = 0;
        target.typing = setInterval(() => {
            const session = window.zed!.getService("session_manager").getSession("/a.txt");
            session.insert({ row, column: session.getLine(row).length }, `${letter}${target.count++};`);
        }, 40);
    }, [row, letter] as const);
    const enough = (who: Page) => who.evaluate(() => {
        clearInterval((window as any).typing);
        return (window as any).count as number;
    });
    await page.evaluate(() => window.zed!.getService("config").setPreference("saveTimeout", 100));
    await typing(page, 1, "h");
    await typing(guest, 3, "g");
    await page.waitForTimeout(1_000);
    await choose(page, "Stop sharing…");
    await press(page, "Stop sharing");
    await expect(sign(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    await runCommand(page, SHARE);
    await press(page, "Same devices as last time");
    await expect(dialog(page)).toContainText("You are sharing this folder");
    await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    // The guest is shut out by the next step: what it has typed is to be here first
    const theirs = await enough(guest);
    await expect.poll(() => value(page)).toContain(`g${theirs - 1};`);
    await choose(page, "Unpair all devices…");
    await press(page, "Unpair all devices");
    await expect(sign(page)).toHaveText(/nobody else here/);
    await page.waitForTimeout(500);
    const mine = await enough(page);
    const all = (letter: string, count: number) => Array.from({ length: count }, (_, i) => `${letter}${i};`).join("");
    const wanted = `\n${all("h", mine)}\n\n${all("g", theirs)}\nend\n`;
    expect(await value(page)).toBe(wanted);
    await expect.poll(() => read(page, "/a.txt")).toBe(wanted);
    await expect.poll(() => isLive(page)).toBe("live");
    expect(await fileList(page)).toEqual(["/a.txt"]);
    await guest.context().close();
});

test("while a folder is shared, a file is not deleted or renamed; afterwards it can be", async ({ page }) => {
    await ready(page, { "/a.txt": "one", "/b.txt": "two" });
    await gotoFile(page, "/a.txt");
    await share(page);
    await press(page, "Cancel invitation");
    await expect.poll(() => isLive(page)).toBe("live");
    for (const command of ["File:Delete", "File:Rename"]) {
        await runCommand(page, command);
        await expect(notices(page)).toContainText("is not possible while the folder is shared");
        await expect(page.locator("#dialog")).toHaveCount(0);
        await notices(page).getByRole("button", { name: "Dismiss" }).first().click();
    }
    expect(await read(page, "/a.txt")).toBe("one");
    await choose(page, "Stop sharing…");
    await press(page, "Stop sharing");
    await expect(sign(page)).toHaveCount(0);
    await runCommand(page, "File:Delete");
    await page.locator("#dialog").getByRole("button", { name: "OK" }).click();
    await expect.poll(() => read(page, "/a.txt")).toBeNull();
});
