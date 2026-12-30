/**
 * Files of a shared session (`aceedit:`) that several people edit at once: a
 * second tab with the same project is the second editor, and the holder of the
 * stand-in a third. aceedit.net is never contacted.
 */
import type { Page } from "@playwright/test";
import { runInSandbox, writeFile, writeUserConfig } from "./extension";
import { activeSession, expect, gotoFile, runCommand, test, waitForProject } from "./fixtures";
import { fileList } from "./local_folder";
import { openSession, shared } from "./session_relay";

const value = (page: Page) => activeSession(page).then((session) => session.value);
const notices = (page: Page) => page.locator("#data-notices");
const shownPath = (page: Page) => page.locator(".pathbar .path").first();
/** For keys: the text field of the editor that is active */
const focus = (page: Page) => page.evaluate(() => window.zed!.getService("editor").getActiveEditor().focus());
const cursorTo = (page: Page, row: number, column: number) => page.evaluate(([row, column]) => {
    const editor = window.zed!.getService("editor").getActiveEditor();
    editor.gotoLine(row! + 1, column, false);
    editor.focus();
}, [row, column]);

interface Heard {
    events: string[];
}

/** Notes what happens to files from now on, and gives it back in order */
async function listen(page: Page) {
    await page.evaluate(() => {
        const events: string[] = [];
        Object.assign(window, { heard: { events } });
        const bus = window.zed!.getService("eventbus");
        for (const name of ["sessionchanged", "sessionupdated", "sessionbeforesave", "sessionsaved", "filechanged"]) {
            bus.on(name, (about: { filename: string } | string) => events.push(`${name} ${typeof about === "string" ? about : about.filename}`));
        }
        const fs = window.zed!.getService("fs");
        for (const name of ["readFile", "writeFile", "writeChecked", "watchFile"]) {
            const real = fs[name];
            fs[name] = function (path: string, ...rest: unknown[]) {
                if (path !== "/.zedstate") {
                    events.push(`${name} ${path}`);
                }
                return real.call(this, path, ...rest);
            };
        }
    });
    return () => page.evaluate(() => (window as unknown as { heard: Heard }).heard.events.splice(0));
}

/** A second editor with the same project and file */
async function second(page: Page, url: { url: string; title: string }, path: string) {
    const other = await page.context().newPage();
    await openSession(other, url);
    await gotoFile(other, path);
    return other;
}

for (const [name, end] of [["LF", "\n"], ["CRLF", "\r\n"]] as const) {
    test(`two who type in one file, and a third, end with the same text, ${name}`, async ({ page }) => {
        const { holder, project } = await shared(page, { "a.txt": ["one", "two", "three", ""].join(end) });
        await gotoFile(page, "/a.txt");
        const other = await second(page, project, "/a.txt");
        await cursorTo(page, 0, 3);
        await cursorTo(other, 2, 5);
        for (const round of ["a", "b", "c"]) {
            await Promise.all([page.keyboard.type(` ${round}1🙂`, { delay: 15 }), other.keyboard.type(`${round}2`, { delay: 20 })]);
            holder.files.get("a.txt")!.insert(0, `é${round}${end}`);
            await other.keyboard.press("Enter");
        }
        await page.keyboard.press("Backspace");
        const wanted = ["éc", "éb", "éa", "one a1🙂 b1🙂 c1", "two", "threea2", "b2", "c2", "", ""].join(end);
        await expect.poll(() => holder.text("a.txt")).toBe(wanted);
        await expect.poll(() => value(page)).toBe(wanted);
        await expect.poll(() => value(other)).toBe(wanted);
    });
}

test("a colleague's typing marks nothing unsaved, saves nothing and loads nothing; a pause counts as saved", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    await page.waitForTimeout(1500);
    const heard = await listen(page);
    for (const letter of "typing") {
        holder.files.get("a.txt")!.insert(0, letter);
        await page.waitForTimeout(120);
        expect((await activeSession(page)).dirty).toBe(false);
    }
    await expect.poll(() => value(page)).toBe("gnipytone\n");
    // Longer than the watcher waits (0.25 s) and than an automatic save (2 s)
    await page.waitForTimeout(3000);
    expect(await heard()).toEqual([...Array(6).fill("sessionupdated /a.txt"), "sessionsaved /a.txt"]);
    // One's own typing is with the others at once, and is not saved either
    await focus(page);
    await page.keyboard.type("x");
    await expect.poll(() => holder.text("a.txt")).toContain("x");
    expect((await activeSession(page)).dirty).toBe(false);
    await page.waitForTimeout(3000);
    expect(await heard()).toEqual(["sessionchanged /a.txt", "sessionsaved /a.txt"]);
    expect(await page.evaluate(() => window.zed!.getService("session_manager").saveAll())).toBe(true);
    // Shown again, it is still not watched as a file
    await page.evaluate(() => window.zed!.getService("session_manager").go("/a.txt"));
    expect(await heard()).toEqual([]);
});

test("handlers tidy the text only when this user saves, and two editors do not answer each other", async ({ page }) => {
    const { holder, project } = await shared(page, { "a.txt": "one  \ntwo  \n" });
    await writeFile(page, "configfs", "/tidy.js", `var session = require("zed/session");
        module.exports = function(info) {
            return session.getText(info.path).then(function(text) {
                return session.setText(info.path, text.replace(/ +$/gm, "") + "tidied\\n");
            });
        };`);
    await writeFile(page, "configfs", "/react.js", `var session = require("zed/session");
        module.exports = function(info) {
            return session.getText(info.path).then(function(text) {
                return /teh/.test(text) ? session.setText(info.path, text.replace(/teh/g, "the") + "reacted\\n") : null;
            });
        };`);
    await writeUserConfig(page, JSON.stringify({
        preferences: { joinSessions: true },
        handlers: { save: ["Test:Tidy"], change: ["Test:React"] },
        commands: { "Test:Tidy": { scriptUrl: "/tidy.js" }, "Test:React": { scriptUrl: "/react.js" } }
    }));
    await page.reload();
    await waitForProject(page);
    await gotoFile(page, "/a.txt");
    const other = await second(page, project, "/a.txt");
    // Somebody else types what the "change" handler of both would answer
    holder.files.get("a.txt")!.insert(0, "teh ");
    await expect.poll(() => value(page)).toContain("teh");
    await page.waitForTimeout(4000);
    expect(holder.text("a.txt")).toBe("teh one  \ntwo  \n");

    await focus(page);
    await page.bringToFront();
    await runCommand(page, "File:Save");
    await expect.poll(() => holder.text("a.txt")).toContain("tidied");
    await page.waitForTimeout(5000);
    // Once each: the handler for changes answers the edit that the other handler made here
    const text = holder.text("a.txt")!;
    expect(text.match(/tidied/g)).toHaveLength(1);
    expect(text.match(/reacted/g)).toHaveLength(1);
    expect(text).toBe("the one\ntwo\ntidied\nreacted\n");
    for (const tab of [page, other]) {
        expect(await value(tab)).toBe(text);
    }
});

test("a text that an extension sets as a whole does not take away what a colleague types", async ({ page }) => {
    const { holder, relay } = await shared(page, { "a.txt": "a  \nb\nc\n" });
    await gotoFile(page, "/a.txt");
    await cursorTo(page, 2, 1);
    relay.lose();
    expect(await runInSandbox(page, `var session = require("zed/session");
        return session.setText("/a.txt", "a\\nb\\nc\\n").then(function() { return "done"; });`)).toBe("done");
    holder.files.get("a.txt")!.insert(5, " typed");
    relay.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => holder.text("a.txt"), { timeout: 20_000 }).toBe("a\nb typed\nc\n");
    await expect.poll(() => value(page)).toBe("a\nb typed\nc\n");
    expect(await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().getCursorPosition())).toEqual({ row: 2, column: 1 });
});

test("an edit above does not move what the user looks at or types into", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n") });
    await gotoFile(page, "/a.txt");
    await cursorTo(page, 150, 8);
    await page.waitForTimeout(500);
    const at = () => page.evaluate(() => {
        const editor = window.zed!.getService("editor").getActiveEditor();
        const { row, column } = editor.getCursorPosition();
        return { line: editor.session.getLine(row) as string, column, y: Math.round(editor.renderer.textToScreenCoordinates(row, column).pageY) };
    });
    const before = await at();
    expect(before.line).toBe("line 150");
    // With one that is wrapped into several rows
    holder.files.get("a.txt")!.insert(0, "new\n" + "long ".repeat(200) + "\nnew\n");
    await expect.poll(() => value(page)).toContain("new");
    await page.waitForTimeout(500);
    expect(await at()).toEqual(before);
    holder.files.get("a.txt")!.delete(0, 500);
    await expect.poll(() => value(page).then((text) => text.startsWith("new"))).toBe(false);
    await page.waitForTimeout(500);
    expect(await at()).toEqual(before);
    await page.keyboard.type("!");
    await expect.poll(() => holder.text("a.txt")).toContain("line 150!\n");

    // Somewhere else than the cursor: the first line shown stays
    const top = () => page.evaluate(() => {
        const editor = window.zed!.getService("editor").getActiveEditor();
        return editor.session.getLine(editor.getFirstVisibleRow()) as string;
    });
    await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().scrollToLine(250, false, false));
    await page.waitForTimeout(300);
    const first = await top();
    holder.files.get("a.txt")!.insert(0, "x\nx\nx\n");
    await expect.poll(() => value(page).then((text) => text.startsWith("x"))).toBe(true);
    await page.waitForTimeout(300);
    expect(await top()).toBe(first);
});

test("undo takes back one's own typing only, with a colleague typing in the same file and line", async ({ page }) => {
    const { holder, project } = await shared(page, { "a.txt": "one\ntwo\n" });
    await gotoFile(page, "/a.txt");
    const other = await second(page, project, "/a.txt");
    const all = async (wanted: string) => {
        await expect.poll(() => holder.text("a.txt")).toBe(wanted);
        await expect.poll(() => value(page)).toBe(wanted);
        await expect.poll(() => value(other)).toBe(wanted);
    };
    await cursorTo(page, 1, 3);
    await cursorTo(other, 1, 0);
    // Both at once, in one line
    await Promise.all([page.keyboard.type(" mine", { delay: 30 }), other.keyboard.type("THEIRS ", { delay: 25 })]);
    await all("one\nTHEIRS two mine\n");
    await cursorTo(other, 1, 13);
    await other.keyboard.type("X");
    await all("one\nTHEIRS two miXne\n");
    await page.keyboard.press("Control+z");
    await all("one\nTHEIRS twoX\n");
    await page.keyboard.press("Control+Shift+z");
    await all("one\nTHEIRS two miXne\n");
    // The X, the space and the word before it
    for (let steps = 0; steps < 3; steps++) {
        await other.keyboard.press("Control+z");
    }
    await all("one\ntwo mine\n");
    await page.keyboard.press("Control+z");
    await all("one\ntwo\n");

    // More of them than there are steps
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await all("one\ntwo\n");
    await cursorTo(page, 1, 0);
    await page.keyboard.type("THEIRS ");
    await cursorTo(page, 1, 10);
    await page.keyboard.type("mine");
    await all("one\nTHEIRS twomine\n");
    // Nothing to undo after the page is loaded again
    await page.keyboard.type("last");
    expect(await page.evaluate(() => {
        const editor = window.zed!.getService("editor");
        const { undo, redo } = editor.getSessionState(editor.getActiveSession()).history;
        return [editor.getActiveSession().getUndoManager().canUndo(), undo.length, redo.length];
    })).toEqual([true, 0, 0]);
    await page.waitForTimeout(3000);
    await page.reload();
    await waitForProject(page);
    await expect.poll(() => value(page)).toBe("one\nTHEIRS twominelast\n");
    await focus(page);
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(300);
    expect(holder.text("a.txt")).toBe("one\nTHEIRS twominelast\n");
    // Not even with a saved state that has steps in it
    expect(await page.evaluate(() => {
        const editor = window.zed!.getService("editor");
        const session = editor.getActiveSession();
        const step = [{ action: "insert", start: { row: 0, column: 0 }, end: { row: 0, column: 3 }, lines: ["one"] }];
        editor.setSessionState(session, { ...editor.getSessionState(session), history: { format: 2, undo: [step], redo: [] } });
        return session.getUndoManager().canUndo();
    })).toBe(false);
});

test("undo goes to the place of the change, and no further than it has to", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n") });
    await gotoFile(page, "/a.txt");
    const at = () => page.evaluate(() => {
        const editor = window.zed!.getService("editor").getActiveEditor();
        const { row, column } = editor.getCursorPosition();
        return {
            line: editor.session.getLine(row) as string, column, selected: editor.getSelectedText() as string,
            seen: editor.isRowFullyVisible(row) as boolean, top: Math.round(editor.session.getScrollTop())
        };
    });
    // In view, with the cursor somewhere else in view: nothing moves
    await cursorTo(page, 150, 0);
    await page.keyboard.press("Shift+End");
    await page.keyboard.press("Delete");
    await cursorTo(page, 155, 2);
    await page.waitForTimeout(500);
    const { top } = await at();
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(500);
    expect(await at()).toEqual({ line: "line 150", column: 8, selected: "line 150", seen: true, top });

    // Out of view, and others have put lines above it: there, not where it was
    await cursorTo(page, 200, 8);
    await page.keyboard.type("!");
    await cursorTo(page, 5, 0);
    holder.files.get("a.txt")!.insert(0, "new\n".repeat(50));
    await expect.poll(() => value(page)).toContain("new");
    await page.waitForTimeout(500);
    await page.keyboard.press("Control+z");
    await expect.poll(() => holder.text("a.txt")).not.toContain("!");
    await expect.poll(at).toMatchObject({ line: "line 200", column: 8, selected: "", seen: true });
});

test("what an extension or a save handler changes is one step; undo is told as a change and a save, and answered by no handler", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "teh one  \nb  \nc  \n" });
    await writeFile(page, "configfs", "/tidy.js", `var session = require("zed/session");
        module.exports = function(info) {
            return session.getText(info.path).then(function(text) {
                return session.setText(info.path, text.replace(/ +$/gm, "") + "tidied\\n");
            });
        };`);
    await writeFile(page, "configfs", "/react.js", `var session = require("zed/session");
        module.exports = function(info) {
            return session.getText(info.path).then(function(text) {
                return /teh/.test(text) ? session.setText(info.path, text.replace(/teh/g, "the")) : null;
            });
        };`);
    await writeUserConfig(page, JSON.stringify({
        preferences: { joinSessions: true },
        handlers: { save: ["Test:Tidy"], change: ["Test:React"] },
        commands: { "Test:Tidy": { scriptUrl: "/tidy.js" }, "Test:React": { scriptUrl: "/react.js" } }
    }));
    await page.reload();
    await waitForProject(page);
    await gotoFile(page, "/a.txt");
    await focus(page);
    await runCommand(page, "File:Save");
    // The save handler, and the one for changes, which answers it
    await expect.poll(() => holder.text("a.txt"), { timeout: 15_000 }).toBe("the one\nb\nc\ntidied\n");
    await page.waitForTimeout(3000);
    const heard = await listen(page);
    await page.keyboard.press("Control+z");
    await expect.poll(() => holder.text("a.txt")).toBe("teh one\nb\nc\ntidied\n");
    // Longer than the handler for changes waits
    await page.waitForTimeout(4000);
    expect(await heard()).toEqual(["sessionupdated /a.txt", "sessionsaved /a.txt"]);
    expect(holder.text("a.txt")).toBe("teh one\nb\nc\ntidied\n");
    expect((await activeSession(page)).dirty).toBe(false);
    await page.keyboard.press("Control+z");
    await expect.poll(() => holder.text("a.txt")).toBe("teh one  \nb  \nc  \n");

    // Two calls of an extension, one after the other
    expect(await runInSandbox(page, `var session = require("zed/session");
        return session.setText("/a.txt", "1\\n").then(function() {
            return session.replaceRange("/a.txt", { start: { row: 0, column: 0 }, end: { row: 0, column: 1 } }, "2");
        }).then(function() { return "done"; });`)).toBe("done");
    await expect.poll(() => holder.text("a.txt")).toBe("2\n");
    await page.keyboard.press("Control+z");
    await expect.poll(() => holder.text("a.txt")).toBe("1\n");
    await page.keyboard.press("Control+z");
    await expect.poll(() => holder.text("a.txt")).toBe("teh one  \nb  \nc  \n");
});

test("what was typed in a new file before it was shared can be undone, until others change it", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "x" });
    await gotoFile(page, "/new.txt");
    await page.keyboard.type("first second", { delay: 40 });
    await expect.poll(() => holder.text("new.txt"), { timeout: 10_000 }).toBe("first second");
    await page.keyboard.type(" third", { delay: 40 });
    await expect.poll(() => holder.text("new.txt")).toBe("first second third");
    for (const wanted of ["first second", "first", ""]) {
        await page.keyboard.press("Control+z");
        await expect.poll(() => holder.text("new.txt")).toBe(wanted);
    }
    for (const wanted of ["first", "first second", "first second third"]) {
        await page.keyboard.press("Control+Shift+z");
        await expect.poll(() => holder.text("new.txt")).toBe(wanted);
    }
    expect(await value(page)).toBe("first second third");

    await gotoFile(page, "/other.txt");
    await page.keyboard.type("mine", { delay: 40 });
    await expect.poll(() => holder.text("other.txt"), { timeout: 10_000 }).toBe("mine");
    holder.files.get("other.txt")!.insert(0, "THEIRS ");
    await expect.poll(() => value(page)).toBe("THEIRS mine");
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(300);
    expect([await value(page), holder.text("other.txt")]).toEqual(["THEIRS mine", "THEIRS mine"]);
});

test("a new file is shared from its first save", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "x" });
    await gotoFile(page, "/new.txt");
    const heard = await listen(page);
    await page.keyboard.type("first");
    await expect.poll(() => holder.text("new.txt"), { timeout: 10_000 }).toBe("first");
    await page.keyboard.type(" second");
    await expect.poll(() => holder.text("new.txt"), { timeout: 1500 }).toBe("first second");
    holder.files.get("new.txt")!.insert(0, "0 ");
    await expect.poll(() => value(page)).toBe("0 first second");
    expect((await activeSession(page)).dirty).toBe(false);
    // It was not saved on purpose, so nothing may tidy it
    const events = await heard();
    expect(events.filter((event) => event.startsWith("writeChecked"))).toHaveLength(1);
    expect(events).not.toContain("sessionbeforesave /new.txt");
});

test("a removed file stays on the screen, and File:Save brings it back; a renamed one is followed", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "text\n", "b.txt": "x" });
    await gotoFile(page, "/a.txt");
    holder.files.delete("a.txt");
    await expect(notices(page)).toContainText("/a.txt was removed from the session on another device");
    await expect(notices(page)).not.toContainText("kept in this browser");
    await expect(shownPath(page)).toHaveText("/a.txt [Read Only]");
    await focus(page);
    await page.keyboard.type("nowhere");
    await page.keyboard.press("Control+z");
    expect(await value(page)).toBe("text\n");
    await runCommand(page, "File:Save");
    await expect.poll(() => holder.text("a.txt")).toBe("text\n");
    await expect(shownPath(page)).toHaveText("/a.txt");
    await expect(notices(page)).not.toContainText("was removed");
    await cursorTo(page, 0, 4);
    await page.keyboard.type("!");
    await expect.poll(() => holder.text("a.txt")).toBe("text!\n");

    holder.doc.transact(() => {
        holder.files.delete("a.txt");
        holder.put("c.txt", "text!\n");
        holder.meta.set("lastRename", { from: "a.txt", to: "c.txt" });
    });
    await expect(shownPath(page)).toHaveText("/c.txt");
    await expect.poll(() => fileList(page)).toEqual(["/b.txt", "/c.txt"]);
    await focus(page);
    await page.keyboard.type("?");
    await expect.poll(() => holder.text("c.txt")).toBe("text!?\n");
    await expect(notices(page)).toHaveText("");
});

test("text that was typed into a file that somebody replaced is offered again, and never put over theirs", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    await page.keyboard.type("mine ");
    await expect.poll(() => holder.text("a.txt")).toBe("mine one\n");
    holder.put("a.txt", "theirs\n");
    await expect.poll(() => value(page)).toBe("theirs\n");
    await expect(notices(page)).toContainText("/a.txt was replaced by another version");
    await page.waitForTimeout(3000);
    await page.reload();
    await waitForProject(page);
    const question = page.locator("#recovery-dialog");
    await expect(question).toContainText("Unsaved changes to /a.txt");
    await question.getByRole("button", { name: "Restore" }).click();
    await expect(notices(page)).toContainText("/a.txt.bak");
    await expect.poll(() => holder.text("a.txt.bak")).toBe("mine one\n");
    expect(holder.text("a.txt")).toBe("theirs\n");
    await expect(question).toHaveCount(0);
});

test("what is typed offline is kept and sent when the connection is back", async ({ page }) => {
    const { holder, relay } = await shared(page, { "a.txt": "one\ntwo\n" });
    await gotoFile(page, "/a.txt");
    relay.lose();
    await cursorTo(page, 0, 3);
    await page.keyboard.type(" offline");
    await page.keyboard.press("Control+z");
    expect(await value(page)).toBe("one\ntwo\n");
    await page.keyboard.press("Control+Shift+z");
    expect((await activeSession(page)).dirty).toBe(false);
    // Until the editor has noted which file is open
    await page.waitForTimeout(3000);
    expect(holder.text("a.txt")).toBe("one\ntwo\n");
    // The page may go: the offline copy has it
    await page.reload();
    await waitForProject(page);
    await expect.poll(() => value(page), { timeout: 15_000 }).toBe("one offline\ntwo\n");
    holder.files.get("a.txt")!.insert(7, " theirs");
    relay.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => holder.text("a.txt"), { timeout: 20_000 }).toBe("one offline\ntwo theirs\n");
    await expect.poll(() => value(page)).toBe("one offline\ntwo theirs\n");
});
