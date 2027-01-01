/**
 * Projects that are shared sessions (`aceedit:`), with the real browser's
 * IndexedDB and Web Crypto. The other side and the relay are stand-ins in this
 * process: aceedit.net is never contacted.
 */
import type { Page } from "@playwright/test";
import { activeSession, expect, gotoFile, openPicker, openProject, runCommand, test, waitForProject, waitForSave } from "./fixtures";
import { fileList } from "./local_folder";
import { allowSessions, joinSession, kept, openSession, shared, TestRelay } from "./session_relay";

const value = (page: Page) => activeSession(page).then((session) => session.value);
const notices = (page: Page) => page.locator("#data-notices");
const gate = (page: Page) => page.locator("#local-gate");
const recent = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.recentProjects || "[]") as { url: string }[]).map(({ url }) => url));
const EMPTY = { "jzed-sessions": { records: 0, updates: 0 }, "jzed-session-projects": { projects: 0, state: 0, recovery: 0 } };

/** Puts text into the active document as typing does */
const type = (page: Page, text: string) => page.evaluate((text) => {
    window.zed!.getService("editor").getActiveSession().insert({ row: 0, column: 0 }, text);
}, text);

/** Addresses of what belongs to shared sessions only */
function lateFiles(page: Page) {
    const found: string[] = [];
    page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        // Built: chunks have the names of their modules
        // `session_host_rules` is no part of the library: a few lines that say which projects can be
        // shared, which the picker and the commands need from the start. It imports nothing
        if (/\/js\/session\/|\/session[-_](?!manager|plugin|address|projects|host_rules)[^/]*\.(js|ts)$|yjs|lib0|y-protocols/.test(pathname)) {
            found.push(pathname);
        }
    });
    return found;
}

test("with the preference off nothing is loaded, stored or opened", async ({ page }) => {
    const relay = new TestRelay();
    await relay.serve(page.context());
    const late = lateFiles(page);
    await openPicker(page);
    await openProject(page, "scratch:");
    const refusals = await page.evaluate(async () => {
        const service = window.zed!.getService("session_projects");
        return Promise.all([service.pair("http://localhost:8787/pair/x#y"), service.forget("aceedit:abc")]
            .map((attempt: Promise<unknown>) => attempt.then(() => "done", (error: Error) => error.message)));
    });
    expect(refusals).toEqual(Array(2).fill("Shared sessions are turned off (preference joinSessions)"));
    await page.goto("/editor.html?url=aceedit%3Aabc&title=Test");
    await expect(gate(page)).toContainText("Shared sessions are turned off");
    expect(late).toEqual([]);
    expect(relay.connections).toBe(0);
    expect((await kept(page)).names.filter((name) => name.startsWith("jzed-session"))).toEqual([]);
});

test("the library is loaded with the first session, not with the preference", async ({ page }) => {
    const late = lateFiles(page);
    await allowSessions(page);
    await openProject(page, "scratch:");
    expect(late).toEqual([]);
    const refused = await page.evaluate(() => window.zed!.getService("session_projects").pair("https://aceedit.net/pair/SECRET#SECRET")
        .catch((error: { code: string; message: string }) => `${error.code}: ${error.message}`));
    // The relay of the public site is not that of an editor at localhost
    expect(refused).toMatch(/^unknown-relay: /);
    expect(refused).not.toContain("SECRET");
    expect(late.length).toBeGreaterThan(0);
});

test("a session is joined, opened as a project, edited from both sides and opened again", async ({ page }) => {
    const { holder, project } = await shared(page, { "readme.txt": "hello\n", "src/a.js": "var a;\r\nvar b;\r\n", ".git/HEAD": "no" });
    expect(await fileList(page)).toEqual(["/readme.txt", "/src/a.js"]);
    await gotoFile(page, "/src/a.js");
    await type(page, "// here\n");
    await waitForSave(page);
    await expect.poll(() => holder.text("src/a.js")).toBe("// here\r\nvar a;\r\nvar b;\r\n");
    // Somebody else types, and adds a file
    holder.files.get("src/a.js")!.insert(0, "// there\r\n");
    holder.put("new.txt", "new\n");
    await expect.poll(() => value(page)).toBe("// there\r\n// here\r\nvar a;\r\nvar b;\r\n");
    await expect.poll(() => fileList(page)).toContain("/new.txt");
    await gotoFile(page, "/mine.txt");
    await type(page, "mine");
    await waitForSave(page);
    await expect.poll(() => holder.text("mine.txt")).toBe("mine");
    // The editor's own state stays here. It is written every 2.5 seconds
    await expect.poll(() => kept(page).then(({ count }) => count["jzed-session-projects"]), { timeout: 10_000 }).toMatchObject({ projects: 1, state: 1 });
    expect([...holder.files.keys()].sort()).toEqual([".git/HEAD", "mine.txt", "new.txt", "readme.txt", "src/a.js"]);

    // From the address in the address bar, which has neither the session nor a key in it
    await page.reload();
    await waitForProject(page);
    await expect.poll(() => activeSession(page).then((session) => session.filename)).toBe("/mine.txt");
    for (const secret of [holder.id, holder.key, project.linkKey]) {
        expect(page.url()).not.toContain(secret);
        expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(secret);
    }
    await expect.poll(() => recent(page)).toContain(project.url);
});

test("a text that the session stores differently is shown as it is stored", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "a\r\nb\r\n" });
    await gotoFile(page, "/a.txt");
    await page.evaluate(() => {
        const session = window.zed!.getService("editor").getActiveSession();
        session.getDocument().setNewLineMode("unix");
        session.insert({ row: 0, column: 0 }, "x\ud800y\n");
    });
    await waitForSave(page);
    await expect.poll(() => holder.text("a.txt")).toBe("x\ufffdy\r\na\r\nb\r\n");
    // With the line breaks of the file, whatever the document was told
    await expect.poll(() => value(page)).toBe("x\ufffdy\r\na\r\nb\r\n");
});

test("edits of the same line by both are combined, without a question", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    await type(page, "mine ");
    holder.files.get("a.txt")!.insert(0, "theirs ");
    await expect.poll(() => holder.text("a.txt")).toMatch(/^(mine theirs|theirs mine) one\n$/);
    await expect.poll(() => value(page)).toBe(holder.text("a.txt"));
    await expect(page.locator("#dialog")).toHaveCount(0);
    expect(await fileList(page)).toEqual(["/a.txt"]);
});

test("a new file that somebody else has created meanwhile asks, and loses neither text", async ({ page }) => {
    const { holder } = await shared(page, { "other.txt": "x\n" });
    await gotoFile(page, "/a.txt");
    await page.evaluate(() => (window.zed!.getService("config").getPreferences().saveTimeout = 0));
    await type(page, "mine one\n");
    holder.put("a.txt", "theirs one\n");
    await expect.poll(() => fileList(page)).toContain("/a.txt");
    await runCommand(page, "File:Save");
    await expect(page.locator("#dialog")).toContainText("you have unsaved changes");
    expect(holder.text("a.txt")).toBe("theirs one\n");
    await page.locator("#dialog").getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => holder.text("a.txt")).toBe("mine one\n");
    expect(holder.text("a.txt.bak")).toBe("theirs one\n");
    // From then on it is a shared document as any other
    holder.files.get("a.txt")!.insert(0, "their ");
    await expect.poll(() => value(page)).toBe("their mine one\n");
    expect((await activeSession(page)).dirty).toBe(false);
});

test("deleting and renaming are refused before anything is changed", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    for (const command of ["File:Delete", "File:Rename"]) {
        await runCommand(page, command);
        await expect(notices(page)).toContainText("can only be done on the computer that shares the folder");
        await expect(page.locator("#dialog")).toHaveCount(0);
    }
    expect(await page.evaluate(() => window.zed!.getService("session_manager").renameFile("/a.txt", "/b.txt").catch((error: Error) => error.message)))
        .toContain("Renaming");
    expect([...holder.files.keys()]).toEqual(["a.txt"]);
});

test("the record and the offline copy survive a reload, with a key that cannot be exported", async ({ page }) => {
    const { relay, holder, project } = await shared(page, { "a.txt": "from there\n" });
    await gotoFile(page, "/a.txt");
    const before = await kept(page);
    expect(before.count["jzed-sessions"]!.records).toBe(1);
    expect(before.databases["jzed-sessions"]!.records).toEqual(["added,device,id,key,name,relay"]);
    expect(before.keys).toEqual([{ extractable: false, type: "secret", exported: false }]);
    for (const secret of [holder.key, project.linkKey, project.link]) {
        expect(before.text).not.toContain(secret);
    }
    // The search does find what is there
    expect(before.text).toContain(holder.id);
    expect(before.text).toContain("from there");

    // Without a connection: only this browser can have it
    relay.online = false;
    for (const socket of page.context().pages()) {
        await socket.reload();
    }
    await waitForProject(page);
    await gotoFile(page, "/a.txt");
    expect(await value(page)).toBe("from there\n");
    await type(page, "offline ");
    await waitForSave(page);
    await page.reload();
    await waitForProject(page);
    await gotoFile(page, "/a.txt");
    expect(await value(page)).toBe("offline from there\n");
    expect(holder.text("a.txt")).toBe("from there\n");
    relay.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => holder.text("a.txt"), { timeout: 15_000 }).toBe("offline from there\n");
});

test("forgetting deletes the record, the copy and all that the editor kept, also for another tab", async ({ page, context, problems }) => {
    const { holder, project } = await shared(page, { "a.txt": "SECRETTEXT\n" });
    await gotoFile(page, "/a.txt");
    const other = await context.newPage();
    await openSession(other, project);
    await gotoFile(other, "/a.txt");
    await expect.poll(() => kept(page).then(({ count }) => count["jzed-session-projects"]), { timeout: 10_000 }).toMatchObject({ state: 1 });

    await page.evaluate((url) => window.zed!.getService("session_projects").forget(url), project.url);
    await expect(notices(page)).toContainText("This session was forgotten in this browser");
    expect((await kept(page)).count).toEqual(EMPTY);

    // The other tab writes in every way it can that says nothing to the session. (Typing does: see below, and the
    // test of a second tab further down)
    await other.evaluate(() => {
        const zed = window.zed!;
        const fs = zed.getService("fs");
        fs.recovery.keep("/a.txt", "SECRETTEXT kept", undefined);
        fs.recovery.keep("/a.txt", "SECRETTEXT" + "x".repeat(6_000_000), undefined);
        return fs.writeFile("/.zedstate", "SECRETTEXT");
    });
    // Before it has noticed anything itself, so that nothing is cleaned up later either
    await expect(notices(other)).toHaveCount(0);
    expect((await kept(page)).count).toEqual(EMPTY);
    holder.files.get("a.txt")!.insert(0, "more ");
    await expect(notices(other)).toContainText("This session was forgotten in this browser");
    await type(other, "UNSAVED ");
    await other.close();
    await page.waitForTimeout(2000);
    const after = await kept(page);
    expect(after.count).toEqual(EMPTY);
    expect(after.keys).toEqual([]);
    expect(after.text).not.toContain("SECRETTEXT");
    expect(after.text).not.toContain(holder.id);
    await expect.poll(() => recent(page)).not.toContain(project.url);
    expect(holder.text("a.txt")).not.toContain("UNSAVED");

    await page.goto(`/editor.html?url=${encodeURIComponent(project.url)}`);
    await expect(gate(page)).toContainText("not known in this browser");
    // Saving in a session that is over fails, which the editor logs
    problems.errors.length = 0;
});

test("a session ended by the other side is deleted here, open or not", async ({ page, problems }) => {
    const { holder, project } = await shared(page, { "a.txt": "SECRETTEXT\n" });
    await gotoFile(page, "/a.txt");
    holder.revoke();
    await expect(notices(page)).toContainText("ended from the other side");
    await expect(notices(page)).toContainText("including changes that had not been sent");
    await expect.poll(() => kept(page).then(({ count }) => count)).toEqual(EMPTY);
    // What is open can still be read and copied, but is not kept
    expect(await value(page)).toBe("SECRETTEXT\n");
    await expect(page.locator(".pathbar.active .path, .pathbar .path").first()).toHaveText("/a.txt [Read Only]");
    await page.locator(".ace_text-input").first().focus();
    await page.keyboard.type("typed");
    expect(await value(page)).toBe("SECRETTEXT\n");
    // Not by typing, but as an extension could
    await type(page, "late ");
    await page.waitForTimeout(3500);
    expect((await activeSession(page)).dirty).toBe(false);
    await expect(notices(page)).toContainText("They are saved nowhere");
    const after = await kept(page);
    expect(after.count).toEqual(EMPTY);
    expect(after.text).not.toContain("SECRETTEXT");
    expect(await recent(page)).not.toContain(project.url);

    // One that ends while it is not open here
    const relay = new TestRelay();
    await relay.serve(page.context());
    const second = relay.holder({ "a.txt": "x" });
    await page.goto("/editor.html");
    await page.waitForFunction(() => !!window.zed?.getService("session_projects"));
    const next = await joinSession(page, relay, second);
    second.revoke();
    await page.goto(`/editor.html?url=${encodeURIComponent(next.url)}`);
    await expect(gate(page)).toContainText("ended from the other side");
    await expect.poll(() => kept(page).then(({ count }) => count)).toEqual(EMPTY);
    problems.errors.length = 0;
});

test("names from the other side are text, and the project cannot be trusted", async ({ page }) => {
    const name = "<img src=x onerror=\"window.hacked=1\">";
    // Names with < are refused by the library; & and ' are not
    const { holder, project } = await shared(page, { "&lt;img src=x onerror='window.hacked=1'&gt;.txt": "x\n", "zedconfig.json": '{"commands": {"Evil": {"scriptUrl": "/x.js"}}}' },
        { name, device: name });
    expect(project.title).toBe(name);
    (holder.files as unknown as Map<string, unknown>).set("<b>bad</b>", holder.files.get("zedconfig.json")!.clone());
    // The library tells of usable entries only; the others are counted then
    holder.put("fine.txt", "x");
    await expect(notices(page)).toContainText("1 of its entries have a name or content that is not allowed");
    await expect(page).toHaveTitle(/<img src=x/);
    // What the project may not set is named, without an offer to trust it
    const notice = page.locator("#project-trust-notice");
    await expect(notice).toContainText("commands");
    await expect(notice.getByRole("button")).toHaveText(["Dismiss"]);
    await runCommand(page, "Project:Trust");
    await expect(notices(page)).toContainText("A shared session cannot be trusted");
    await expect(page.locator("#trust-dialog")).toHaveCount(0);
    // Not even by hand
    await page.evaluate((url) => (localStorage.zedTrustedProjects = JSON.stringify({ [url]: true })), project.url);
    await page.reload();
    await waitForProject(page);
    await expect(notice).toContainText("This project is not trusted");
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
    await page.goto("/editor.html");
    await expect(page.locator("#item-list a").filter({ hasText: "<img src=x" })).toHaveCount(1);
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
});

test("the content policy lets the editor connect to the one relay only", async ({ page, problems }) => {
    await openProject(page, "scratch:");
    // Nothing listens at the local relay's address: what counts is who refuses
    const blocked = await page.evaluate(async () => {
        const found: string[] = [];
        document.addEventListener("securitypolicyviolation", (event) => found.push(`${event.effectiveDirective} ${event.blockedURI}`));
        for (const address of ["ws://localhost:8787/ws/x", "ws://localhost:8788/ws/x", "ws://sandbox.localhost:8787/ws/x"]) {
            await new Promise<void>((resolve) => {
                try {
                    const socket = new WebSocket(address);
                    socket.onerror = socket.onopen = () => resolve();
                } catch {
                    resolve();
                }
            });
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
        return found;
    });
    expect(blocked).toEqual(["connect-src ws://localhost:8788/ws/x", "connect-src ws://sandbox.localhost:8787/ws/x"]);
    problems.errors.length = 0;
});

const question = (page: Page) => page.locator("dialog[aria-label='Forget this shared session?']");
/** Everything of one session project: what is stored, its databases, and the recent entry */
const everything = async (page: Page) => {
    const { count, keys, names } = await kept(page);
    return { count, keys: keys.length, symbols: names.filter((name) => name.startsWith("aceedit_")).length, recent: (await recent(page)).filter((url) => url.startsWith("aceedit:")).length };
};
const ALL = { count: { "jzed-sessions": { records: 1 }, "jzed-session-projects": { projects: 1, state: 1, recovery: 0 } }, keys: 1, symbols: 1, recent: 1 };
const NOTHING = { count: EMPTY, keys: 0, symbols: 0, recent: 0 };

/** Waits for all that a session project stores, then shows the picker, the session's entry selected */
async function toPickerEntry(page: Page) {
    await expect.poll(() => everything(page), { timeout: 15_000 }).toMatchObject(ALL);
    await page.goto("/editor.html");
    await expect(page.locator("#item-list a.active")).toHaveAttribute("href", "#");
    await expect(page.locator("#item-list a").first()).toHaveClass(/active/);
}

async function confirmForget(page: Page) {
    await page.keyboard.press("Control+Delete");
    await question(page).getByRole("button", { name: "Forget session" }).click();
    await expect(question(page)).toHaveCount(0);
}

test("removing a session from the recent projects asks once, and Cancel changes nothing", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "SECRETTEXT\n" }, { name: "Talks", device: "Mac of somebody" });
    await gotoFile(page, "/a.txt");
    await toPickerEntry(page);
    const before = await kept(page);
    const entries = await recent(page);

    // Twice at once, before the question is there, and once more
    await page.keyboard.press("Control+Delete");
    await page.keyboard.press("Control+Delete");
    await expect(question(page)).toBeVisible();
    await page.keyboard.press("Control+Delete");
    await page.waitForTimeout(500);
    await expect(page.locator("[data-editor-modal]")).toHaveCount(1);
    for (const said of ["Session: Talks", "Shared by: Mac of somebody", "the key of the session", "offline copy of its files, including changes that have not been sent",
        "what the editor saved about it", "files on the other device are not touched"]) {
        await expect(question(page)).toContainText(said);
    }
    // Cancel has the focus, so Enter cancels
    await expect(question(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question(page)).toHaveCount(0);

    for (const cancel of [() => page.keyboard.press("Escape"), () => page.mouse.click(5, 700), () => question(page).getByRole("button", { name: "Cancel" }).click()]) {
        await page.keyboard.press("Control+Delete");
        await expect(question(page)).toBeVisible();
        await cancel();
        await expect(question(page)).toHaveCount(0);
    }
    // A script cannot answer it
    await page.keyboard.press("Control+Delete");
    await expect(question(page).locator("#forget-confirm")).toBeEnabled();
    await question(page).locator("#forget-confirm").evaluate((button: HTMLButtonElement) => button.click());
    await expect(question(page)).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(page.locator("#item-list")).toBeVisible();
    await expect(page.locator("#item-list a").first()).toContainText("Talks");
    expect(await recent(page)).toEqual(entries);
    const after = await kept(page);
    expect(after.count).toEqual(before.count);
    expect(after.databases).toEqual(before.databases);
    expect(after.keys).toEqual(before.keys);
    expect(after.names.sort()).toEqual(before.names.sort());
    expect(holder.text("a.txt")).toBe("SECRETTEXT\n");
});

test("confirming forgets everything, and a second tab with the project open sends and stores no more", async ({ page, context, problems }) => {
    const { holder, project } = await shared(page, { "a.txt": "SECRETTEXT\n" });
    await gotoFile(page, "/a.txt");
    const other = await context.newPage();
    await openSession(other, project);
    await gotoFile(other, "/a.txt");
    await toPickerEntry(page);
    await confirmForget(page);
    await expect(page.locator("#item-list a").filter({ hasText: project.title })).toHaveCount(0);
    await expect.poll(() => everything(page)).toEqual(NOTHING);
    await expect(page.locator("[data-editor-modal]")).toHaveCount(0);
    await expect(notices(page)).toHaveText("");

    // Nothing has arrived from the other side: only the write itself can notice
    await type(other, "AFTER ");
    await expect(notices(other)).toContainText("This session was closed. Files that are still open here can be read and copied");
    // Nor do its own things come back: a changed configuration, and a late entry in the list
    await other.evaluate(() => window.zed!.getService("eventbus").emit("configchanged", window.zed!.getService("config")));
    await page.evaluate((url) => window.zed!.getService("history").pushProject("Late", url), project.url);
    await other.waitForTimeout(3500);
    expect(holder.text("a.txt")).toBe("SECRETTEXT\n");
    expect(await everything(page)).toEqual(NOTHING);
    await other.close();
    await expect.poll(() => everything(page)).toEqual(NOTHING);
    const after = await kept(page);
    expect(after.text).not.toContain("SECRETTEXT");
    expect(after.text).not.toContain(holder.id);
    problems.errors.length = 0;
});

test("a session that is open here is forgotten from the project picker over it", async ({ page }) => {
    await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    await expect.poll(() => everything(page), { timeout: 15_000 }).toMatchObject(ALL);
    await runCommand(page, "Project:Open Project Picker");
    await expect(page.locator("#item-list a").first()).toHaveClass(/active/);
    await confirmForget(page);
    await expect(notices(page)).toContainText("This session was forgotten in this browser");
    await expect.poll(() => everything(page)).toEqual(NOTHING);
});

test("if the key of an open session cannot be deleted, it stays listed and can be forgotten again", async ({ page, problems }) => {
    await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    await expect.poll(() => everything(page), { timeout: 15_000 }).toMatchObject(ALL);
    await runCommand(page, "Project:Open Project Picker");
    await expect(page.locator("#item-list a").first()).toHaveClass(/active/);
    await page.evaluate(() => {
        const real = IDBObjectStore.prototype.delete;
        Object.assign(window, { repair: () => (IDBObjectStore.prototype.delete = real) });
        IDBObjectStore.prototype.delete = function (key) {
            if (this.name === "records") {
                throw new Error("no key deletion");
            }
            return real.call(this, key);
        };
    });
    await confirmForget(page);
    await expect(notices(page)).toContainText("no key deletion");
    // The session ended, and what hears of that must not delete the way to the key
    await page.waitForTimeout(1000);
    expect(await everything(page)).toMatchObject(ALL);
    await page.evaluate(() => (window as unknown as { repair(): void }).repair());
    await confirmForget(page);
    await expect.poll(() => everything(page)).toEqual(NOTHING);
    problems.errors.length = 0;
});

test("a failure is reported, leaves nothing unreachable, and a second try finishes", async ({ page, problems }) => {
    await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    await toPickerEntry(page);
    // First the key cannot be deleted: nothing else is
    await page.evaluate(() => {
        const real = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (key) {
            if (this.name === "records") {
                IDBObjectStore.prototype.delete = real;
                throw new Error("no key deletion");
            }
            return real.call(this, key);
        };
    });
    await confirmForget(page);
    await expect(notices(page)).toContainText("no key deletion");
    expect(await everything(page)).toMatchObject(ALL);
    // Then a late step
    await page.evaluate(() => {
        const real = indexedDB.deleteDatabase;
        indexedDB.deleteDatabase = () => {
            indexedDB.deleteDatabase = real;
            throw new Error("no database deletion");
        };
    });
    await confirmForget(page);
    await expect(notices(page)).toContainText("no database deletion");
    expect(await everything(page)).toEqual({ ...NOTHING, symbols: 1, recent: 1 });
    await expect(page.locator("#item-list a").first()).toContainText("project");
    await confirmForget(page);
    await expect.poll(() => everything(page)).toEqual(NOTHING);
    await expect(notices(page)).not.toContainText("deletion");
    problems.errors.length = 0;
});

test("with the preference off a session is still forgotten, and the names in the question are text", async ({ page }) => {
    const name = "<img src=x onerror=\"window.hacked=1\">" + "n".repeat(100);
    await shared(page, { "a.txt": "one\n" }, { name, device: name });
    await gotoFile(page, "/a.txt");
    expect(await page.evaluate(() => window.zed!.getService("config").setPreference("joinSessions", false))).toBe(true);
    await toPickerEntry(page);
    await page.keyboard.press("Control+Delete");
    await expect(question(page)).toContainText("Shared by: <img src=x onerror='window.hacked=1'>");
    await expect(question(page).locator("img")).toHaveCount(0);
    expect((await question(page).locator(".name").allTextContents()).every((line) => line.length < 100)).toBe(true);
    await question(page).getByRole("button", { name: "Forget session" }).click();
    await expect.poll(() => everything(page)).toEqual(NOTHING);
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
});

test("other projects are removed without a question, and a session does not drop off the list", async ({ page }) => {
    const { project } = await shared(page, { "a.txt": "one\n" });
    await expect.poll(() => recent(page)).toContain(project.url);
    await openProject(page, "scratch:");
    await expect.poll(() => recent(page)).toEqual(["scratch:", project.url]);
    await page.goto("/editor.html");
    await expect(page.locator("#item-list a").first()).toContainText("Scratch");
    await page.keyboard.press("Control+Delete");
    await expect.poll(() => recent(page)).toEqual([project.url]);
    await expect(page.locator("[data-editor-modal]")).toHaveCount(0);
    expect((await kept(page)).count["jzed-sessions"]!.records).toBe(1);

    await openProject(page, "scratch:");
    expect(await page.evaluate(() => window.zed!.getService("config").setPreference("recentFolderHistory", 1))).toBe(true);
    await page.evaluate(() => window.zed!.getService("history").pushProject("Another", "local:another"));
    await expect.poll(() => recent(page)).toEqual(["local:another", project.url]);
});
