/**
 * The others in a shared session: their cursors, names and open files. Two tabs
 * with the same project are two devices; the holder is the stand-in, which knows
 * nothing of cursors, or a stranger that sends what it likes.
 */
import * as encoding from "lib0/encoding";
import type { Page } from "@playwright/test";
import * as Y from "yjs";
import { encodeState } from "../app/js/session/awareness";
import type { SessionHolder } from "../unit/support/session_holder";
import { activeSession, expect, gotoFile, openProject, test, waitForProject } from "./fixtures";
import { openSession, shared } from "./session_relay";

const LINES = ["one", "two 🙂 end", "\tthree", ...Array.from({ length: 200 }, (_, i) => `line ${i}`), ""];
const caret = (page: Page) => page.locator("#editor-wrapper .session-caret");
const selection = (page: Page) => page.locator("#editor-wrapper .session-selection");
const label = (page: Page) => page.locator("#editor-wrapper .session-name");
const count = (page: Page) => page.locator("#session-count");
const people = (page: Page) => page.locator("dialog #people li");

const select = (page: Page, row: number, column: number, toRow = row, toColumn = column) => page.evaluate(([row, column, toRow, toColumn]) => {
    const editor = window.zed!.getService("editor").getActiveEditor();
    editor.focus();
    editor.selection.setSelectionRange({ start: { row, column }, end: { row: toRow, column: toColumn } });
}, [row, column, toRow, toColumn]);

/** How far the drawn cursor is from where ACE itself would draw one at that place, in pixels */
const distance = (page: Page, row: number, column: number) => page.evaluate(([row, column]) => {
    const editor = window.zed!.getService("editor").getActiveEditor();
    const drawn = document.querySelector("#editor-wrapper .session-caret");
    if (!drawn) {
        return 1000;
    }
    const at = editor.renderer.textToScreenCoordinates(row, column);
    const box = drawn.getBoundingClientRect();
    return Math.max(Math.abs(box.left + 1 - at.pageX), Math.abs(box.top - at.pageY));
}, [row, column] as [number, number]);
const isAt = (page: Page, row: number, column: number) => expect.poll(() => distance(page, row, column), { message: `cursor at ${row}, ${column}` }).toBeLessThan(1.5);

/** Everything about the document here that a cursor of somebody else must leave alone */
const state = (page: Page) => page.evaluate(() => {
    const editor = window.zed!.getService("editor").getActiveEditor();
    const session = editor.getSession();
    return {
        value: session.getValue(), dirty: !!session.dirty, undo: session.getUndoManager().hasUndo(), scroll: session.getScrollTop(),
        left: session.getScrollLeft(), selection: JSON.stringify(editor.selection.getRange()), folds: session.getAllFolds().length
    };
});

async function second(page: Page, project: { url: string; title: string }, path?: string) {
    const other = await page.context().newPage();
    await openSession(other, project);
    if (path) {
        await gotoFile(other, path);
    }
    return other;
}

/** A state from the holder's connection, as any device in the session could send it */
let clock = 0;
const forge = (holder: SessionHolder, state: unknown, id = 77, sender = `device-${id}`) => holder.send((encoder) => {
    encoding.writeVarUint(encoder, 16);
    encoding.writeVarString(encoder, sender);
    encoding.writeVarUint8Array(encoder, encodeState(id, ++clock, JSON.stringify(state)));
});
const cursorAt = (holder: SessionHolder, path: string, index: number) => {
    const place = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(holder.files.get(path)!, index));
    return { file: path, cursor: { anchor: place, head: place } };
};

for (const [name, end] of [["LF", "\n"], ["CRLF", "\r\n"]] as const) {
    test(`the other's cursor and selection are at the right place, and move with edits, ${name}`, async ({ page }) => {
        const { project } = await shared(page, { "a.txt": LINES.join(end), "b.txt": "bee" });
        await gotoFile(page, "/a.txt");
        const other = await second(page, project, "/a.txt");
        await select(other, 1, 7);
        await isAt(page, 1, 7);
        await expect(caret(page)).toHaveCount(1);
        await expect(selection(page)).toHaveCount(0);
        await expect(label(page)).toHaveClass(/shown/);
        const before = await state(page);

        // After a tab, and over several lines
        await select(other, 1, 4, 2, 3);
        await isAt(page, 2, 3);
        await expect(selection(page)).toHaveCount(2);
        expect(await state(page)).toEqual(before);

        // Edits here, above and in the line. The other one's page is not asked again
        await select(page, 0, 0);
        await page.keyboard.type("new 🙃\nx");
        await isAt(page, 3, 3);
        // Each word is a step of its own
        for (let steps = 0; steps < 5 && (await state(page)).value !== before.value; steps++) {
            await page.keyboard.press("ControlOrMeta+z");
        }
        expect(await state(page)).toMatchObject({ value: before.value, undo: false });
        await isAt(page, 2, 3);
        // Typing there takes it along
        await select(other, 2, 1);
        await other.keyboard.type("abc");
        await isAt(page, 2, 4);

        // Another file, and back
        await gotoFile(other, "/b.txt");
        await expect(caret(page)).toHaveCount(0);
        await expect(label(page)).toHaveCount(0);
        await gotoFile(page, "/b.txt");
        await expect(caret(page)).toHaveCount(1);
        await gotoFile(page, "/a.txt");
        await expect(caret(page)).toHaveCount(0);
        await expect(label(page)).toHaveCount(0);
    });
}

test("a cursor out of sight scrolls nothing, and one in a fold opens nothing", async ({ page }) => {
    const { project } = await shared(page, { "a.txt": LINES.join("\n") });
    await gotoFile(page, "/a.txt");
    const other = await second(page, project, "/a.txt");
    await select(other, 150, 2);
    await expect(count(page)).toHaveText("3");
    const before = await state(page);
    await select(other, 190, 2);
    await other.waitForTimeout(500);
    expect(await state(page)).toEqual(before);
    await expect(caret(page)).toHaveCount(0);
    await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().gotoLine(191, 0, false));
    await isAt(page, 190, 2);
    await page.evaluate(() => {
        const session = window.zed!.getService("editor").getActiveSession();
        const range = session.getSelection().getRange();
        range.setStart(185, 0);
        range.setEnd(195, 0);
        session.addFold("...", range);
    });
    await select(other, 191, 3);
    await other.waitForTimeout(500);
    expect((await state(page)).folds).toBe(1);
});

test("a cursor goes when its page is closed, and when the session ends", async ({ page }) => {
    const { relay, holder, project } = await shared(page, { "a.txt": "one\ntwo\n" });
    await gotoFile(page, "/a.txt");
    await expect(count(page)).toBeHidden();
    const other = await second(page, project, "/a.txt");
    await expect(caret(page)).toHaveCount(1);
    await expect(count(page)).toHaveText("3");
    // The page says goodbye when it goes. If it was not the end, the next move brings the cursor back
    await other.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await expect(caret(page)).toHaveCount(0);
    await select(other, 1, 1);
    await isAt(page, 1, 1);
    // Without a goodbye, as after a crash. The relay tells that nobody but the holder is left
    await other.close();
    relay.loseLast();
    await expect(caret(page)).toHaveCount(0);
    await expect(count(page)).toBeHidden();
    const again = await second(page, project, "/a.txt");
    await expect(caret(page)).toHaveCount(1);
    holder.revoke();
    await expect(caret(page)).toHaveCount(0);
    await expect(label(page)).toHaveCount(0);
    await expect(caret(again)).toHaveCount(0);
});

test("a cursor of which nothing more is heard goes after half a minute; its name fades, and shows under the mouse", async ({ page }) => {
    await page.clock.install();
    const { holder } = await shared(page, { "a.txt": "one\ntwo\nthree\n" });
    await gotoFile(page, "/a.txt");
    await page.clock.runFor(1_000);
    await forge(holder, { name: "Ann", color: 2, kind: "person", ...cursorAt(holder, "a.txt", 6) });
    await expect.poll(async () => {
        await page.clock.runFor(200);
        return caret(page).count();
    }).toBe(1);
    await isAt(page, 1, 2);
    await expect(caret(page)).toHaveClass(/session-color-2/);
    await expect(label(page)).toHaveClass(/shown/);
    await page.clock.runFor(2_500);
    await expect(label(page)).not.toHaveClass(/shown/);
    const box = (await caret(page).boundingBox())!;
    await page.mouse.move(box.x + 3, box.y + 5);
    await expect(label(page)).toHaveClass(/shown/);
    await page.mouse.move(box.x + 80, box.y + 5);
    await expect(label(page)).not.toHaveClass(/shown/);
    await page.clock.runFor(20_000);
    await expect(caret(page)).toHaveCount(1);
    await page.clock.runFor(15_000);
    await expect(caret(page)).toHaveCount(0);
});

test("a hostile name is text, a colour is one of ours, and a path of no file is not shown", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "one\ntwo\n" }, { device: "Mac \u00b7 Chrome" });
    await gotoFile(page, "/a.txt");
    const name = "<img src=x onerror=window.hacked=1>\u202e\n&lt;";
    await forge(holder, { name, color: "red;background:url(//x)", kind: "<b>", ...cursorAt(holder, "a.txt", 1) });
    await forge(holder, { name: "\u200b", file: "secret/none.txt" }, 78);
    await expect(label(page)).toHaveText("<img src=x onerror=window.hacked=1> &lt;");
    await expect(label(page)).toHaveClass("session-name session-color-0 shown");
    await expect(page.locator(".session-names img")).toHaveCount(0);
    await page.locator("#session-status button").click();
    await expect(people(page)).toHaveText([/ \(you\), device, in a\.txt$/, "Mac \u00b7 Chrome (has the files)", "<img src=x onerror=window.hacked=1> &lt;, device, in a.txt", "Unnamed device, device"]);
    await expect(page.locator("dialog")).toContainText("Names are as given by each device. Nobody checks them.");
    await expect(page.locator("dialog #people img")).toHaveCount(0);
    // More than are listed, and the list stays what it is in shape
    for (let id = 100; id < 125; id++) {
        await forge(holder, { name: `n${id}` }, id);
    }
    await expect(people(page)).toHaveCount(21);
    await expect(people(page).last()).toHaveText("and 9 more");
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
});

test("the name is a preference, and a change is seen at once", async ({ page }) => {
    const { holder, project } = await shared(page, { "a.txt": "one\n" });
    await gotoFile(page, "/a.txt");
    const other = await second(page, project, "/a.txt");
    await expect(label(page)).toHaveText(/^(\w[\w ]* · )?jZed$/);
    const set = (value: string | undefined) => other.evaluate((value) => window.zed!.getService("config").setPreference("sessionName", value), value);
    await set("Ann \u202eLee");
    await expect(label(page)).toHaveText("Ann Lee");
    await other.locator("#session-status button").click();
    await expect(people(other).first()).toHaveText("Ann Lee (you), device, in a.txt");
    // Not in the document, where it would stay
    expect(JSON.stringify(holder.doc.toJSON())).not.toContain("Ann");
    await set("x".repeat(41));
    await expect(label(page)).toHaveText(/jZed$/);
});

test("markers are readable in a light and a dark theme", async ({ page }) => {
    const { holder } = await shared(page, { "a.txt": "one\ntwo\n" });
    await gotoFile(page, "/a.txt");
    const themes = await page.evaluate(() => Object.entries(window.zed!.getService("config").getEditorThemes()).map(([name, theme]) => [name, (theme as { dark?: boolean }).dark] as const));
    for (const dark of [true, false]) {
        await page.evaluate((name) => window.zed!.getService("config").setPreference("editorTheme", name), themes.find((theme) => !!theme[1] === dark)![0]);
        for (let color = 0; color < 8; color++) {
            await forge(holder, { name: "Ann", color, ...cursorAt(holder, "a.txt", 5) });
            await expect(caret(page)).toHaveClass(new RegExp(`session-color-${color}$`));
            const contrast = () => page.evaluate(() => {
                const parse = (color: string) => color.match(/[\d.]+/g)!.map(Number);
                const light = (color: string) => {
                    const [r, g, b] = parse(color).slice(0, 3).map((value) => value / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
                    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
                };
                const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
                const editor = document.querySelector("#editor-wrapper .ace_editor")!;
                const name = getComputedStyle(document.querySelector("#editor-wrapper .session-name")!);
                return [ratio(light(getComputedStyle(document.querySelector("#editor-wrapper .session-caret")!).backgroundColor), light(getComputedStyle(editor).backgroundColor)),
                    ratio(light(name.color), light(name.backgroundColor))];
            });
            await expect.poll(async () => (await contrast())[0], { message: `${dark ? "dark" : "light"} ${color}` }).toBeGreaterThan(2.5);
            expect((await contrast())[1]).toBeGreaterThan(4.5);
        }
    }
});

test("without a shared session there is nothing of it", async ({ page }) => {
    await openProject(page, "scratch:");
    await waitForProject(page);
    expect(await activeSession(page)).toBeTruthy();
    expect(await page.evaluate(() => [document.querySelectorAll("[class*=session-], #session-status, #session-count").length, document.adoptedStyleSheets.length])).toEqual([0, 0]);
    expect(await page.evaluate(() => performance.getEntriesByType("resource").filter(({ name }) => /session_(indicator|cursors|project)(?!s)|awareness/.test(name)).length)).toBe(0);
});
