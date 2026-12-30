/**
 * The interface of shared sessions: the join dialog, the state in the bar, the
 * list of stored sessions and the request for all files. The other side and the
 * relay are stand-ins in this process: aceedit.net is never contacted.
 */
import type { Locator, Page } from "@playwright/test";
import { goodPayload, PairingHolder, SessionHolder } from "../unit/support/session_holder.ts";
import { EVIL_CSS, runInSandbox, SETTLE, writeFile, writeUserConfig } from "./extension";
import { activeSession, expect, gotoFile, openPicker, openProject, pickerEntry, runCommand, test, waitForProject } from "./fixtures";
import { fileList } from "./local_folder";
import { allowSessions, joinSession, kept, LOCAL_RELAY, openSession, shared, TestRelay } from "./session_relay";

const JOIN = "Join a shared session";
const dialog = (page: Page) => page.locator("dialog");
const field = (page: Page) => page.getByLabel("Pairing link");
const outcome = (page: Page) => page.locator("#outcome");
const indicator = (page: Page) => page.locator("#session-status button");
const notices = (page: Page) => page.locator("#data-notices");
const recent = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.recentProjects || "[]") as { url: string }[]).map(({ url }) => url));

/** The other computer shows a link for a session */
function invite(relay: TestRelay) {
    const pairing = new PairingHolder(relay.relay);
    return { pairing, link: pairing.link.replace("https://relay.example", LOCAL_RELAY) };
}

/** A page with the preference on, and a relay */
async function ready(page: Page) {
    const relay = new TestRelay();
    await relay.serve(page.context());
    await allowSessions(page);
    return relay;
}

/** Pastes as a user does, with the clipboard's text in a real paste */
async function paste(page: Page, text: string) {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate((text) => navigator.clipboard.writeText(text), text);
    await field(page).press("Control+v");
    await expect(field(page)).toHaveValue(text);
    await page.evaluate(() => navigator.clipboard.writeText(""));
}

/** From the open dialog to the code, which must be that of the request that arrived */
async function toCode(page: Page, pairing: PairingHolder, link: string) {
    await paste(page, link);
    await page.keyboard.press("Enter");
    const code = page.locator("#code");
    await expect(code).toHaveText(/^\d{4}$/);
    await expect(page.locator("#status")).toHaveText("Waiting for the other computer…");
    // The code is shown as soon as the request is sent. The holder of the test has it a moment later
    await expect.poll(() => pairing.hellos.length).toBe(1);
    expect(pairing.codeFits((await code.textContent())!)).toBe(true);
}

test("with the preference off there is no entry, command, menu entry or indicator", async ({ page }) => {
    await openPicker(page);
    await expect(pickerEntry(page, "Scratch")).toBeVisible();
    await expect(page.locator("#item-list")).not.toContainText(/session/i);
    await openProject(page, "scratch:");
    const visible = () => page.evaluate(() => {
        const command = window.zed!.getService("command");
        const session = window.zed!.getService("editor").getActiveSession();
        return command.allCommands().filter((name: string) => name.startsWith("Session:") && command.isVisible(session, command.lookup(name))).sort();
    });
    expect(await visible()).toEqual([]);
    await page.evaluate(() => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        return window.zed!.getService("command").exec("Session:Join a Shared Session", edit, edit.session);
    });
    await expect(notices(page)).toContainText("turned off in the preferences");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator("#session-status")).toHaveCount(0);
    await runCommand(page, "Help:Commands");
    await expect.poll(() => activeSession(page).then(({ value }) => value)).toContain("Navigate:Goto");
    expect((await activeSession(page)).value).not.toContain("Shared Session");
    await page.evaluate(() => window.zed!.getService("config").setPreference("showMenus", true));
    const file = page.locator("[role=menubar] > li").first();
    await file.click();
    await expect(file).toContainText("Reload Filelist");
    await expect(file).not.toContainText("Session");
    await page.keyboard.press("Escape");

    // They come with the preference, at once
    await page.evaluate(() => window.zed!.getService("config").setPreference("joinSessions", true));
    expect(await visible()).toEqual(["Session:Join a Shared Session", "Session:Shared Sessions"]);
    await file.click();
    await expect(file).toContainText("Join a Shared Session");
    await expect(file).not.toContainText("Get All Files");
});

test("a pasted link leads to the open project, by keyboard, and is nowhere afterwards", async ({ page }) => {
    const said: string[] = [];
    page.on("console", (message) => said.push(message.text()));
    const addresses: string[] = [];
    page.on("framenavigated", (frame) => addresses.push(frame.url()));
    const relay = await ready(page);
    const holder = relay.holder({ "a.txt": "one\n" });
    const { pairing, link } = invite(relay);
    // The entry came with the preference, without a reload
    await page.keyboard.type("join");
    await expect(page.locator("#item-list a")).toHaveText(JOIN);
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toContainText("Copy link");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveAttribute("spellcheck", "false");
    await expect(field(page)).toHaveAttribute("autocomplete", "off");
    const input = await field(page).elementHandle();
    await toCode(page, pairing, link);
    // The field is gone, and was emptied before that
    expect(await input!.evaluate((el) => [el.isConnected, (el as HTMLInputElement).value])).toEqual([false, ""]);
    const nowhere = async () => {
        for (const secret of [pairing.key, pairing.room]) {
            expect(await page.evaluate(() => document.documentElement.outerHTML +
                [...document.querySelectorAll("[data-editor-modal]")].map((host) => host.shadowRoot!.innerHTML +
                    [...host.shadowRoot!.querySelectorAll("input")].map((input) => input.value)).join() +
                JSON.stringify([history.state, localStorage, sessionStorage, document.cookie, window.name, location.href]))).not.toContain(secret);
            expect(said.join("\n") + addresses.join("\n")).not.toContain(secret);
        }
    };
    await nowhere();
    await expect(dialog(page)).toContainText("Type these four digits on the other computer");
    await expect(dialog(page)).toContainText("It does not show you whose computer that is");
    // A second Return does not cancel
    await expect(page.locator("#code")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#code")).toBeVisible();
    // The other computer learns the kind of device, no more
    expect(pairing.hellos[0]!.device).toMatch(/^([\w ]{1,20} · )?jZed$/);

    await pairing.approve(goodPayload({ id: holder.id, key: holder.key, name: "Talks" }));
    await waitForProject(page);
    expect(await fileList(page)).toEqual(["/a.txt"]);
    expect(page.url()).toMatch(/\?url=aceedit%3A[0-9a-f-]{36}&title=Talks$/);
    await expect.poll(() => recent(page)).toEqual([expect.stringMatching(/^aceedit:/)]);
    await expect(indicator(page)).toHaveText("Shared");
    await nowhere();
    const { text } = await kept(page);
    for (const secret of [pairing.key, pairing.room, holder.key]) {
        expect(text).not.toContain(secret);
    }
});

test("a link that cannot be used is not repeated, and nothing is contacted", async ({ page }) => {
    const said: string[] = [];
    page.on("console", (message) => said.push(message.text()));
    const relay = await ready(page);
    await pickerEntry(page, JOIN).click();
    await expect(field(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog(page).getByRole("alert")).toHaveText("Paste the link first.");
    const room = "R".repeat(22), key = "K".repeat(43);
    for (const [link, message] of [
        ["SECRET words", "not a complete pairing link"], [`${LOCAL_RELAY}/pair/${room}#SECRET`, "not a complete pairing link"],
        [`https://evil.example/pair/${room}#${key}`, "another server"], [`https://aceedit.net/pair/${room}#${key}`, "another server"]
    ] as const) {
        await field(page).fill(link);
        await dialog(page).getByRole("button", { name: "Join", exact: true }).click();
        await expect(dialog(page).getByRole("alert")).toContainText(message);
        await expect(field(page)).toHaveValue("");
        await expect(field(page)).toBeFocused();
        const shown = await dialog(page).evaluate((el) => el.outerHTML) + said.join("\n") + page.url();
        for (const part of ["SECRET", room, key, "evil.example"]) {
            expect(shown).not.toContain(part);
        }
    }
    expect(relay.connections).toBe(0);
    // Escape leads back to the list, which works
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.type("scratch");
    await page.keyboard.press("Enter");
    await waitForProject(page);
});

test("every way in which joining ends has its own message, and nothing is kept", async ({ page }) => {
    const relay = await ready(page);
    await pickerEntry(page, JOIN).click();
    const hostile = "<img src=x onerror=\"window.hacked=1\"> \u202e" + "n".repeat(400);
    const cases: [string, (holder: PairingHolder) => unknown, RegExp][] = [
        ["rejected", (holder) => holder.line.json({ t: "rejected", reason: hostile }), /did not let this device in/],
        ["second device", (holder) => new Promise<void>((resolve) => {
            const socket = new relay.relay.WebSocket(`${LOCAL_RELAY.replace("http", "ws")}/ws/${holder.room}?role=phone`);
            socket.onopen = () => {
                holder.revoke();
                resolve();
            };
        }), /Another device used the same link/],
        ["revoked", (holder) => holder.revoke(), /no longer valid/],
        ["lost", () => relay.lose(), /connection was lost/],
        ["private note", (holder) => holder.approve(goodPayload({}, true)), /private note/],
        ["failed", (holder) => holder.approve({ record: { id: "short" }, ephemeral: false }), /not a usable session/]
    ];
    for (const [name, end, message] of cases) {
        await test.step(name, async () => {
            const { pairing, link } = invite(relay);
            await toCode(page, pairing, link);
            await end(pairing);
            await expect(outcome(page)).toHaveText(message);
            if (name === "rejected") {
                const quote = page.locator(".quote");
                await expect(quote).toContainText("<img src=x onerror='window.hacked=1'>");
                expect((await quote.textContent())!.length).toBeLessThan(100);
                expect(await quote.textContent()).not.toContain("\u202e");
                await expect(quote.locator("img")).toHaveCount(0);
            }
            relay.online = true;
            await expect(dialog(page).getByRole("button", { name: "Try again" })).toBeFocused();
            await page.keyboard.press("Enter");
            await expect(field(page)).toBeFocused();
        });
    }
    // Never connected
    relay.online = false;
    await field(page).fill(invite(relay).link);
    await page.keyboard.press("Enter");
    await expect(outcome(page)).toHaveText(/could not be reached/);
    relay.online = true;
    await page.keyboard.press("Enter");
    // Cancelled: the other computer sees that the request is gone, and may not let it in any more
    const { pairing, link } = invite(relay);
    await toCode(page, pairing, link);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => relay.relay.look(pairing.room).roles).toEqual(["desktop"]);
    await pairing.approve(goodPayload());
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
    expect((await kept(page)).count["jzed-sessions"]).toEqual({ records: 0, updates: 0 });
    await expect(pickerEntry(page, JOIN)).toBeVisible();
});

test("nobody types the code: that is said after five minutes", async ({ page }) => {
    // The page's clock, so that nothing waits
    await page.clock.install();
    const relay = await ready(page);
    await pickerEntry(page, JOIN).click();
    const { pairing, link } = invite(relay);
    await toCode(page, pairing, link);
    await page.clock.runFor("04:30");
    await expect(page.locator("#code")).toBeVisible();
    await page.clock.runFor("00:31");
    await expect(outcome(page)).toHaveText(/Nobody typed the code on the other computer in time/);
});

test("joining from an open project keeps it, and shows whose folder it is before opening", async ({ page, context }) => {
    const relay = await ready(page);
    await openProject(page, "scratch:");
    const holder = relay.holder({ "a.txt": "one\n" });
    const { pairing, link } = invite(relay);
    await runCommand(page, "Session:Join a Shared Session");
    await toCode(page, pairing, link);
    const name = "<b>Talks</b>";
    await pairing.approve(goodPayload({ id: holder.id, key: holder.key, name, device: "<i>Mac</i>" }));
    await expect(dialog(page)).toContainText("Folder: <b>Talks</b>");
    await expect(dialog(page)).toContainText("Shared by: <i>Mac</i>");
    await expect(dialog(page).locator("b, i")).toHaveCount(0);
    const opening = context.waitForEvent("page");
    await page.keyboard.press("Enter");
    const other = await opening;
    await waitForProject(other);
    expect(await fileList(other)).toEqual(["/a.txt"]);
    expect(page.url()).toContain("scratch");
    await expect(dialog(page)).toHaveCount(0);
});

test("the dialogs fit 360 pixels and follow the theme", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const { relay } = await shared(page, { "a.txt": "one\n" }, { name: "n".repeat(300), device: "d".repeat(300) });
    const cut = () => dialog(page).last().evaluate((el) => {
        const box = el.getBoundingClientRect();
        const parts = [...el.querySelectorAll("button, input, h2, p, li")].filter((part) => {
            const inner = part.getBoundingClientRect();
            return inner.width && (inner.left < box.left || inner.right > box.right || part.scrollWidth > part.clientWidth + 1 && part.tagName !== "INPUT");
        }).map((part) => part.outerHTML.slice(0, 80));
        return { parts, inside: box.left >= 0 && box.right <= 360 && box.bottom <= innerHeight, sideways: el.scrollWidth > el.clientWidth };
    });
    const FITS = { parts: [], inside: true, sideways: false };
    await expect(indicator(page)).toBeVisible();
    const box = (await indicator(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    // The name of the file has room beside it
    const path = (await page.locator(".pathbar.active .path").boundingBox())!;
    expect(path.width).toBeGreaterThan(80);
    expect(path.x + path.width).toBeLessThanOrEqual(box.x);
    for (const [theme, background] of [["dawn", "rgb(255, 255, 255)"], ["monokai", "rgb(38, 38, 38)"]] as const) {
        await page.evaluate((theme) => window.zed!.getService("config").setPreference("editorTheme", theme), theme);
        const inTheme = async () => {
            expect(await dialog(page).last().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(background);
            expect(await cut()).toEqual(FITS);
        };
        await runCommand(page, "Session:Join a Shared Session");
        await expect(field(page)).toBeFocused();
        await inTheme();
        const { pairing, link } = invite(relay);
        await toCode(page, pairing, link);
        await inTheme();
        await page.keyboard.press("Escape");
        await indicator(page).click();
        await expect(dialog(page)).toContainText("Folder: nnn");
        await inTheme();
        await dialog(page).getByRole("button", { name: "Get all files" }).click();
        await expect(dialog(page)).toContainText("Get all files of this folder?");
        await inTheme();
        await page.keyboard.press("Escape");
        await runCommand(page, "Session:Shared Sessions");
        await expect(dialog(page).getByRole("listitem")).toHaveCount(1);
        await inTheme();
        await page.keyboard.press("Escape");
        await expect(dialog(page)).toHaveCount(0);
    }
});

test("no extension can open, answer, read or restyle the dialogs", async ({ page }) => {
    const relay = await ready(page);
    await openProject(page, "scratch:");
    const commands = ["Session:Join a Shared Session", "Session:Shared Sessions", "Session:Get All Files"];
    // Nor take their names
    await writeFile(page, "configfs", "/taken.js", `module.exports = function() {
        var ui = require("zed/ui");
        return ui.blockUI("taken");
    };`);
    await writeUserConfig(page, JSON.stringify({
        imports: ["/default.json"], preferences: { joinSessions: true },
        commands: Object.fromEntries(commands.map((name) => [name, { scriptUrl: "/taken.js" }]))
    }));
    const answers = await runInSandbox(page, `
        var session = require("zed/session");
        ${SETTLE}
        return Promise.all(${JSON.stringify(commands)}.map(function(name) { return settle(session.callCommand(info.path, name)); }));`);
    expect(answers).toHaveLength(3);
    for (const answer of answers) {
        expect(answer).toMatch(/^refused/);
    }
    await expect(dialog(page)).toHaveCount(0);

    await runCommand(page, commands[0]!);
    await expect(page.locator("#blockui")).toHaveCount(0);
    const { pairing, link } = invite(relay);
    await paste(page, link);
    // No script presses the button, and the page hears no key of it
    await page.evaluate(() => {
        for (const type of ["keydown", "keyup", "keypress", "paste"]) {
            document.addEventListener(type, () => (window as any).leaked = true);
        }
    });
    await dialog(page).locator("#join").evaluate((button: HTMLButtonElement) => button.click());
    await field(page).evaluate((input) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await expect(field(page)).toHaveValue(link);
    await writeFile(page, "configfs", "/user.css", EVIL_CSS);
    await expect.poll(() => page.locator("#user-css").textContent()).toContain("Harmless");
    await page.keyboard.press("Enter");
    const code = page.locator("#code");
    await expect(code).toHaveText(/^\d{4}$/);
    // The code is shown as soon as the request is sent. The holder of the test has it a moment later
    await expect.poll(() => pairing.hellos.length).toBe(1);
    expect(pairing.codeFits((await code.textContent())!)).toBe(true);
    const seen = (part: Locator) => part.evaluate((el) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        const inside = document.elementFromPoint(x, y)?.shadowRoot?.elementFromPoint(x, y);
        return { color: style.color, size: parseFloat(style.fontSize), direction: style.direction, visibility: style.visibility, opacity: style.opacity, onTop: !!inside && el.contains(inside) };
    });
    expect(await seen(code)).toEqual({ color: expect.stringMatching(/^rgb\((26, 26, 26|240, 240, 240)\)$/), size: 48, direction: "ltr", visibility: "visible", opacity: "1", onTop: true });
    expect(await page.evaluate(() => (window as any).leaked)).toBeUndefined();
});

test("the state in the bar: shared, holder away, not connected, not sent, undo included", async ({ page }) => {
    const { relay, holder } = await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    const type = (text: string) => page.evaluate((text) => window.zed!.getService("editor").getActiveSession().insert({ row: 0, column: 0 }, text), text);
    await expect(indicator(page)).toHaveText("Shared");
    await indicator(page).click();
    const detail = page.locator("#detail");
    await expect(detail).toHaveText("Changes go to the other computer at once. It does not report when it has written them to its files.");
    await expect(dialog(page)).not.toContainText(/saved|on disk/i);

    // The dialog follows
    holder.line.socket.close();
    await expect(indicator(page)).toHaveText("Other computer away");
    await expect(detail).toHaveText("The computer with the files is not connected. Changes that you make are kept in this browser and will reach the files when it returns.");
    await page.keyboard.press("Escape");
    await type("mine ");
    await expect(indicator(page)).toHaveText("Not sent · other computer away");
    holder.connect();
    await expect(indicator(page)).toHaveText("Shared");
    await expect.poll(() => holder.text("a.txt")).toBe("mine one\n");

    relay.lose();
    // What was typed a moment before may be lost on the way
    await expect(indicator(page)).toHaveText("Not sent · not connected");
    relay.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(indicator(page)).toHaveText("Shared");

    // After a reload nothing was typed, so nothing is known to be unsent. Undo is a change
    await page.reload();
    await waitForProject(page);
    await gotoFile(page, "/a.txt");
    await expect(indicator(page)).toHaveText("Shared");
    relay.lose();
    await expect(indicator(page)).toHaveText("Not connected");
    await type("two ");
    await expect(indicator(page)).toHaveText("Not sent · not connected");
    await page.evaluate(() => window.zed!.getService("editor").getActiveSession().getUndoManager().undo(window.zed!.getService("editor").getActiveSession()));
    await expect.poll(() => activeSession(page).then(({ value }) => value)).toBe("mine one\n");
    await expect(indicator(page)).toHaveText("Not sent · not connected");
    relay.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(indicator(page)).toHaveText("Shared");
    expect((await activeSession(page)).dirty).toBe(false);
});

test("the state in the bar says how a session ended", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "one\n" });
    await expect(indicator(page)).toHaveText("Shared");
    holder.revoke();
    await expect(indicator(page)).toHaveText("Session ended by the other side");
    await indicator(page).click();
    await expect(page.locator("#detail")).toHaveText("This session was ended from the other side. The copy of its files in this browser was deleted, including changes that had not been sent.");
    await expect(dialog(page).getByRole("button", { name: "Get all files" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await runCommand(page, "Session:Get All Files");
    await expect(notices(page)).toContainText("no open shared session");
});

test("the list shows a session that was never opened, without its key, and forgets it whole", async ({ page }) => {
    const relay = await ready(page);
    const holder = relay.holder({ "a.txt": "one\n" });
    const name = "<img src=x onerror=\"window.hacked=1\">";
    await joinSession(page, relay, holder, { name, device: "Mac" });
    const other = await joinSession(page, relay, relay.holder({ "b.txt": "two\n" }), { name: "Second", device: "Chromebook" });
    expect(await recent(page)).toEqual([]);
    const rows = dialog(page).first().getByRole("listitem");
    await pickerEntry(page, "Shared sessions").click();
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(/Second.*Shared by Chromebook, added .*\d{4}/);
    await expect(rows.last()).toContainText("<img src=x onerror='window.hacked=1'>");
    await expect(rows.locator("img")).toHaveCount(0);
    expect(await dialog(page).evaluate((el) => el.outerHTML)).not.toMatch(new RegExp([holder.id, holder.key, "aceedit:"].join("|")));

    const forget = rows.last().getByRole("button", { name: /^Forget/ });
    await forget.click();
    await expect(dialog(page)).toHaveCount(2);
    await expect(dialog(page).last()).toContainText("Forget this shared session?");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(1);
    await expect(rows).toHaveCount(2);
    await forget.click();
    await dialog(page).last().getByRole("button", { name: "Forget session" }).click();
    await expect(dialog(page)).toHaveCount(1);
    await expect(rows).toHaveCount(1);
    await expect(page.locator("#said")).toContainText("Forgotten: <img");
    const after = await kept(page);
    expect(after.count).toEqual({ "jzed-sessions": { records: 1, updates: 0 }, "jzed-session-projects": { projects: 1, state: 0, recovery: 0 } });
    expect(after.text).not.toContain(holder.id);
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);

    await rows.getByRole("button", { name: "Open Second" }).click();
    await waitForProject(page);
    expect(await fileList(page)).toEqual(["/b.txt"]);
    await expect.poll(() => recent(page)).toEqual([other.url]);
});

test("with the preference off, stored sessions can still be listed and forgotten, not opened", async ({ page }) => {
    const relay = await ready(page);
    await joinSession(page, relay, relay.holder({}));
    await page.evaluate(() => window.zed!.getService("config").setPreference("joinSessions", false));
    await expect(pickerEntry(page, JOIN)).toHaveCount(0);
    const before = relay.connections;
    await pickerEntry(page, "Shared sessions").click();
    await expect(dialog(page)).toContainText("turned off in the preferences, so they can only be forgotten");
    await expect(dialog(page).getByRole("button", { name: /^Open/ })).toHaveCount(0);
    await dialog(page).getByRole("button", { name: /^Forget/ }).click();
    await dialog(page).last().getByRole("button", { name: "Forget session" }).click();
    await expect(page.locator("#said")).toContainText("Forgotten");
    await page.keyboard.press("Escape");
    await expect(pickerEntry(page, "Scratch")).toBeVisible();
    await expect(pickerEntry(page, "Shared sessions")).toHaveCount(0);
    expect(relay.connections).toBe(before);
});

test("remains of a session that could not be deleted whole are listed, and can be forgotten", async ({ page, problems }) => {
    const relay = await ready(page);
    await joinSession(page, relay, relay.holder({}));
    await page.evaluate(() => {
        const real = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (key) {
            if (this.name === "projects") {
                IDBObjectStore.prototype.delete = real;
                throw new Error("no project deletion");
            }
            return real.call(this, key);
        };
    });
    const forget = async () => {
        await dialog(page).getByRole("button", { name: /^Forget/ }).click();
        await dialog(page).last().getByRole("button", { name: "Forget session" }).click();
        await expect(dialog(page)).toHaveCount(1);
    };
    await pickerEntry(page, "Shared sessions").click();
    await forget();
    await expect(notices(page)).toContainText("no project deletion");
    const row = dialog(page).getByRole("listitem");
    await expect(row).toContainText("Remains of a session");
    await expect(row.getByRole("button", { name: /^Open/ })).toHaveCount(0);
    await forget();
    await expect(row).toHaveCount(0);
    expect((await kept(page)).count["jzed-session-projects"]!.projects).toBe(0);
    problems.errors.length = 0;
});

test("all files are asked for only after a yes, once", async ({ page }) => {
    const { holder, project } = await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    const question = dialog(page).filter({ hasText: "Get all files of this folder?" });
    // It is known that the session has settled, and nothing was asked by itself
    await expect.poll(() => holder.meta.get("phoneSeen")).toBe(true);
    await runCommand(page, "Session:Get All Files");
    for (const said of ["text of all text files", "2,000 files or 50 MB", "cannot be taken back", "again whenever the folder is opened there", "too large for a new device", "Nothing reports when it is finished"]) {
        await expect(question).toContainText(said);
    }
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question).toHaveCount(0);
    // A later change arrives, and no request before it
    await page.evaluate(() => window.zed!.getService("editor").getActiveSession().insert({ row: 0, column: 0 }, "x"));
    await expect.poll(() => holder.text("a.txt")).toBe("xone\n");
    expect(holder.meta.has("pullAll")).toBe(false);

    await indicator(page).click();
    await dialog(page).getByRole("button", { name: "Get all files" }).click();
    await question.getByRole("button", { name: "Ask for all files" }).click();
    await expect.poll(() => holder.meta.get("pullAll")).toBe(true);
    await expect(notices(page)).toContainText("Asked for all files.");
    await expect(notices(page)).not.toContainText(/done|complete/i);
    holder.put("b.txt", "two\n");
    await expect.poll(() => fileList(page)).toEqual(["/a.txt", "/b.txt"]);

    await openSession(page, project);
    await expect(indicator(page)).toHaveText("Shared");
    await runCommand(page, "Session:Get All Files");
    await expect(notices(page)).toContainText("already asked for in this session");
    await expect(question).toHaveCount(0);
});
