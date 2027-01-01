/**
 * The parts of the editor that rest on ACE, used as a user uses them. Written
 * against the 2015 ACE that the project came with, and run on it, before it was
 * replaced by the current one, so what they expect is what the editor did
 * then.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { runInSandbox, writeFile, writeUserConfig } from "./extension";
import { activeSession, expect, gotoFile, openProject, runCommand, test, waitForProject, waitForSave } from "./fixtures";
import { shared } from "./session_relay";

const text = (page: Page) => activeSession(page).then((session) => session.value);

/** Opens a new file with this content and the cursor at its start. */
async function openWith(page: Page, file: string, content: string) {
    await writeFile(page, "fs", file, content);
    await gotoFile(page, file);
    await expect.poll(() => text(page)).toBe(content);
}

/** The cursors, and which text each has selected. */
const cursors = (page: Page) => page.evaluate(() => {
    const session = window.zed!.getService("editor").getActiveSession();
    return session.selection.getAllRanges().map((range: any) =>
        [range.start.row, range.start.column, range.end.row, range.end.column].join());
});

const moveTo = (page: Page, row: number, column: number) => page.evaluate(([row, column]) => {
    const edit = window.zed!.getService("editor").getActiveEditor();
    edit.clearSelection();
    edit.moveCursorTo(row, column);
}, [row, column]);

/** The steps that undo takes, oldest first: + for text put in, - for text taken out. */
const steps = (page: Page) => page.evaluate(() => {
    const session = window.zed!.getService("editor").getActiveSession();
    return session.getUndoManager().$undoStack.map((step: any[]) =>
        step.map((delta) => (delta.action === "insert" ? "+" : "-") + delta.lines.join("|")).join(""));
});

/** The texts that undo goes through, back to the oldest. */
const undone = (page: Page) => page.evaluate(() => {
    const edit = window.zed!.getService("editor").getActiveEditor();
    const texts: string[] = [];
    while (edit.session.getUndoManager().canUndo()) {
        edit.undo();
        texts.push(edit.session.getValue());
    }
    return texts;
});

/**
 * Undo in a file of the user's own, with ACE's manager, and in one that is shared
 * with others, with the adapter of `session_undo.ts`: the same to who types.
 */
const PLACES = [
    { where: "", live: false, start: (page: Page) => openProject(page, "scratch:") },
    { where: ", in a shared file", live: true, start: (page: Page) => shared(page, { "other.txt": "" }).then(() => {}) }
];
const isLive = (page: Page) => page.evaluate(() => !!window.zed!.getService("editor").getActiveSession().live);
/** The preference that was set stays, or a shared project could not be opened again */
const userConfig = (page: Page, keybinding: string, live: boolean) =>
    writeUserConfig(page, JSON.stringify({ preferences: { keybinding, ...(live ? { joinSessions: true } : {}) } }));

/** The popup that is open. */
const popup = (page: Page) => page.locator(".ace_editor.ace_autocomplete:visible").first();

for (const { where, live, start } of PLACES) {
    test(`typing, undo and redo${where}`, async ({ page }) => {
        await start(page);
        await openWith(page, "/typing.js", "");
        // Brackets close by themselves, Return indents, a dot asks for completions
        await page.keyboard.type("function greet(name) {");
        await page.keyboard.press("Enter");
        await page.keyboard.type("return name.x;");
        const typed = "function greet(name) {\n    return name.x;\n}";
        expect(await text(page)).toBe(typed);
        await page.waitForTimeout(500);
        expect(await text(page)).toBe(typed);

        await page.keyboard.press("Control+z");
        expect(await text(page)).not.toBe(typed);
        for (let i = 0; i < 30 && await text(page); i++) {
            await page.keyboard.press("Control+z");
        }
        expect(await text(page)).toBe("");
        for (let i = 0; i < 30 && await text(page) !== typed; i++) {
            await page.keyboard.press("Control+Shift+z");
        }
        expect(await text(page)).toBe(typed);

        await page.keyboard.press("Backspace");
        await page.keyboard.press("Control+Backspace");
        await page.keyboard.press("Home");
        await page.keyboard.press("Delete");
        expect(await isLive(page)).toBe(live);
        await waitForSave(page);
        await page.keyboard.press("Control+z");
        expect(await text(page)).not.toBe("");
    });
}

for (const { where, live, start } of PLACES) {
    for (const keys of ["zed", "vim"]) {
        test(`typing is undone word by word (${keys} keys)${where}`, async ({ page }) => {
            await start(page);
            await userConfig(page, keys, live);
            await openWith(page, "/steps.txt", "");
            if (keys === "vim") {
                await expect(page.locator("#editor0")).toHaveClass(/normal-mode/);
                await page.keyboard.type("i");
            }
            // At the speed of a person: ACE looks at each character by itself
            await page.keyboard.type("one two", { delay: 60 });
            await page.keyboard.press("Backspace", { delay: 60 });
            await page.keyboard.press("Backspace", { delay: 60 });
            expect(await isLive(page)).toBe(live);
            if (!live) {
                expect(await steps(page)).toEqual(["+o+n+e", "+ +t+w+o", "-o-w"]);
            }
            expect(await undone(page)).toEqual(["one two", "one", ""]);
        });
    }
}

/**
 * Commands one after the other in one turn of the page, so that nothing that
 * waits for a timer can come in between (as ACE's end of an undo step does,
 * which keys pressed quickly, or a busy page, can overtake). "name text" is a
 * command of the keys with its argument, "move row column" puts the cursor
 * somewhere else, and "menu name" runs a command as the menu does.
 */
const inOneTurn = (page: Page, actions: string[]) => page.evaluate((actions) => {
    const edit = window.zed!.getService("editor").getActiveEditor();
    for (const action of actions) {
        const [, name = action, rest] = /^(insertstring|paste|move|menu) ([^]*)$/.exec(action) ?? [];
        if (name === "move") {
            const [row, column] = rest!.split(" ").map(Number);
            edit.moveCursorTo(row, column);
            edit.clearSelection();
        } else if (name === "menu") {
            window.zed!.getService("command").exec(rest, edit, edit.getSession());
        } else {
            edit.execCommand(name, rest);
        }
    }
}, actions);

const typed = (text: string) => [...text].map((char) => "insertstring " + char);

for (const { where, live, start } of PLACES) {
    for (const keys of ["zed", "vim"]) {
        test(`each command is its own step to undo, however quickly they follow (${keys} keys)${where}`, async ({ page }) => {
            await start(page);
            await userConfig(page, keys, live);
            await openWith(page, "/quick.txt", "one\ntwo\n");
            if (keys === "vim") {
                await expect(page.locator("#editor0")).toHaveClass(/normal-mode/);
                await page.keyboard.type("i");
            }
            expect(await isLive(page)).toBe(live);
            // Each case: what is done, the steps that it leaves, and the texts that undo then goes through
            const cases: [string, string[], string[], string[]][] = [
                ["cut, then paste", ["selectall", "cut", "paste new"], ["-one|two|", "+new"], ["", "one\ntwo\n"]],
                ["paste twice", ["paste a", "paste a"], ["+a", "+a"], ["aone\ntwo\n", "one\ntwo\n"]],
                ["paste over a selection", ["selectall", "paste new"], ["-one|two|+new"], ["one\ntwo\n"]],
                ["delete a line, then type", ["Edit:Remove Line", ...typed("xy")], ["-one|", "+x+y"], ["two\n", "one\ntwo\n"]],
                ["delete a line twice from the menu", ["menu Edit:Remove Line", "menu Edit:Remove Line"], ["-one|", "-two|"], ["two\n", "one\ntwo\n"]],
                ["typing, word by word", typed("one two"), ["+o+n+e", "+ +t+w+o"], ["oneone\ntwo\n", "one\ntwo\n"]],
                ["typing, then deleting", [...typed("ab"), "Edit:Backspace", "Edit:Backspace"], ["+a+b", "-b-a"], ["abone\ntwo\n", "one\ntwo\n"]],
                ["typing in two places", [...typed("a"), "move 1 0", ...typed("b")], ["+a", "+b"], ["aone\ntwo\n", "one\ntwo\n"]],
                ["typing around a cursor key", [...typed("a"), "Cursor:Left", ...typed("b")], ["+a", "+b"], ["aone\ntwo\n", "one\ntwo\n"]]
            ];
            for (const [name, actions, expected, texts] of cases) {
                await page.evaluate(() => {
                    const session = window.zed!.getService("editor").getActiveSession();
                    session.setValue("one\ntwo\n");
                    // ACE ends its own step here a moment later
                    session.markUndoGroup();
                });
                await inOneTurn(page, actions);
                if (!live) {
                    expect.soft(await steps(page), name).toEqual(expected);
                }
                expect.soft(await undone(page), name).toEqual(texts);
            }
            // And undo takes them back one at a time
            await page.evaluate(() => {
                const session = window.zed!.getService("editor").getActiveSession();
                session.setValue("one\n");
                session.markUndoGroup();
            });
            await inOneTurn(page, ["selectall", "cut", "paste new", "Edit:Undo"]);
            expect(await text(page)).toBe("");
            await inOneTurn(page, ["Edit:Undo"]);
            expect(await text(page)).toBe("one\n");
        });
    }
}

for (const { where, live, start } of PLACES) {
    test(`a replayed macro, and a completion that is chosen, are one step each${where}`, async ({ page }) => {
        await start(page);
        await openWith(page, "/whole.txt", "");
        await inOneTurn(page, ["Macro:Toggle Recording", "insertstring a", "Cursor:Left", "insertstring b",
            "Macro:Toggle Recording"]);
        await page.evaluate(() => {
            const session = window.zed!.getService("editor").getActiveSession();
            session.setValue("");
            session.markUndoGroup();
        });
        await inOneTurn(page, ["insertstring c", "Macro:Replay", "insertstring d"]);
        expect(await isLive(page)).toBe(live);
        if (!live) {
            expect(await steps(page)).toEqual(["+c", "+a+b", "+d"]);
        }
        const whole = await text(page);
        const texts = await undone(page);
        expect(texts.map((text) => text.length)).toEqual([whole.length - 1, 1, 0]);

        // Chosen with the mouse, which takes out what was typed and puts in the word
        await openWith(page, "/chosen.js", "var elephant = 1;\nele");
        await page.keyboard.press("Control+End");
        await page.keyboard.press("Tab");
        // At the row's place: the popup lays a layer of its own over its rows
        const row = (await popup(page).locator(".ace_line").filter({ hasText: "elephant" }).boundingBox())!;
        await page.mouse.click(row.x + row.width / 2, row.y + row.height / 2);
        await expect.poll(() => text(page)).toBe("var elephant = 1;\nelephant");
        await inOneTurn(page, ["Edit:Undo"]);
        expect(await text(page)).toBe("var elephant = 1;\nele");
    });
}

test("in a document that cannot be changed, keys change nothing", async ({ page }) => {
    await openProject(page, "manual:");
    const before = await text(page);
    await page.keyboard.type("x ");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Control+v");
    await page.waitForTimeout(500);
    expect(await text(page)).toBe(before);
    await expect(page.locator(".ace_tooltip:visible")).toHaveCount(0);
});

test("the names by which ACE's own menus ask for a command have one", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/names.txt", "abc");
    const run = (name: string, args?: string) => page.evaluate(([name, args]) =>
        window.zed!.getService("editor").getActiveEditor().execCommand(name, args), [name, args]);
    await run("del");
    expect(await text(page)).toBe("bc");
    await run("selectall");
    await run("paste", "xyz");
    expect(await text(page)).toBe("xyz");
    await run("backspace");
    expect(await text(page)).toBe("xy");
    await page.waitForTimeout(500);
    await run("undo");
    await run("undo");
    expect(await text(page)).not.toBe("xy");
    await run("redo");
    await run("redo");
    expect(await text(page)).toBe("xy");
});

for (const { where, live, start } of PLACES) {
    test(`cut, copy and paste, with one cursor and with several${where}`, async ({ page }) => {
        await start(page);
        await openWith(page, "/clip.txt", "one two\nthree\n");
        await page.keyboard.press("Shift+End");
        await page.keyboard.press("Control+c");
        await page.keyboard.press("Control+End");
        await page.keyboard.press("Control+v");
        await expect.poll(() => text(page)).toBe("one two\nthree\none two");
        await page.keyboard.press("Shift+Home");
        await page.keyboard.press("Control+x");
        await expect.poll(() => text(page)).toBe("one two\nthree\n");
        // Nothing selected: nothing is cut or copied
        await moveTo(page, 0, 3);
        await page.keyboard.press("Control+x");
        expect(await text(page)).toBe("one two\nthree\n");
        await page.keyboard.press("Control+Shift+ArrowDown");
        expect(await cursors(page)).toHaveLength(2);
        await page.keyboard.press("Control+v");
        await expect.poll(() => text(page)).toBe("oneone two two\nthrone twoee\n");
        await page.keyboard.press("Control+z");
        await expect.poll(() => text(page)).toBe("one two\nthree\n");
        expect(await isLive(page)).toBe(live);
    });
}

test("pasted code is indented like the place it goes to", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/paste.js", "if (a) {\n    b();\n}\n\n        ");
    await page.keyboard.press("Control+Shift+End");
    await moveTo(page, 0, 0);
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+End");
    await page.keyboard.press("Control+c");
    await moveTo(page, 4, 8);
    await page.keyboard.press("Control+v");
    await expect.poll(() => text(page)).toBe(
        "if (a) {\n    b();\n}\n\n        if (a) {\n            b();\n        }");
});

test("multiple cursors", async ({ page }) => {
    await openProject(page, "scratch:");
    const content = "red apple\nred pear\nred plum\nblue sky\n";
    await openWith(page, "/cursors.txt", content);

    await page.keyboard.press("Control+Shift+ArrowDown");
    await page.keyboard.press("Control+Shift+ArrowDown");
    await page.keyboard.type("> ");
    expect(await text(page)).toBe("> red apple\n> red pear\n> red plum\nblue sky\n");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    expect(await text(page)).toBe(content);
    await page.keyboard.press("Escape");
    expect(await cursors(page)).toHaveLength(1);

    // The word under the cursor, and the next one like it
    await moveTo(page, 0, 1);
    await runCommand(page, "Cursor:Multiple:Add At Next Instance Of Identifier");
    await expect.poll(() => cursors(page)).toEqual(["0,0,0,3", "1,0,1,3"]);
    await page.keyboard.type("green");
    expect(await text(page)).toBe("green apple\ngreen pear\nred plum\nblue sky\n");
    await page.keyboard.press("Escape");

    await moveTo(page, 0, 0);
    await runCommand(page, "Find:All");
    await expect.poll(() => cursors(page)).toEqual(["0,0,0,5", "1,0,1,5"]);
    await page.keyboard.press("Delete");
    expect(await text(page)).toBe(" apple\n pear\nred plum\nblue sky\n");
});

test("find: as typed, next, previous, and replacing all", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/find.txt", "cat dog\nCat dog\ncat dog\n");
    await page.keyboard.press("Control+f");
    await page.locator("#gotoinput").pressSequentially("cat");
    await page.keyboard.press("Enter");
    await expect(page.locator("#gotoinput")).toHaveCount(0);
    await expect.poll(() => cursors(page)).toEqual(["0,0,0,3"]);
    await page.keyboard.press("Control+g");
    const second = await cursors(page);
    await page.keyboard.press("Control+g");
    const third = await cursors(page);
    expect([...second, ...third]).toEqual(["2,0,2,3", "0,0,0,3"]);
    await page.keyboard.press("Control+Shift+g");
    expect(await cursors(page)).toEqual(["2,0,2,3"]);
    // There is no "replace" command: select all of them and type
    await runCommand(page, "Find:All");
    await expect.poll(() => cursors(page).then((all) => all.length)).toBeGreaterThanOrEqual(2);
    await page.keyboard.type("bird");
    expect(await text(page)).toMatch(/^bird dog\n(bird|Cat) dog\nbird dog\n$/);
});

test("folding", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/fold.js", "function a() {\n    if (b) {\n        c();\n    }\n}\nfunction d() {\n    e();\n}\n");
    const rows = () => page.evaluate(() =>
        window.zed!.getService("editor").getActiveSession().getScreenLength());
    const all = await rows();
    // Folding rules come with the mode, which loads after the file is shown: a fold asked for
    // before then does nothing (seen once in a release run)
    await expect(page.locator("#editor0 .ace_fold-widget").first()).toBeVisible();
    await moveTo(page, 0, 14);
    await runCommand(page, "Fold:Fold");
    await expect.poll(rows).toBeLessThan(all);
    await expect(page.locator("#editor0 .ace_fold")).toHaveCount(1);
    await runCommand(page, "Fold:Unfold");
    await expect.poll(rows).toBe(all);
    await runCommand(page, "Fold:Fold All");
    await expect.poll(rows).toBeLessThan(all - 3);
    await runCommand(page, "Fold:Unfold All");
    await expect.poll(rows).toBe(all);
    // The arrow in the gutter
    await page.locator("#editor0 .ace_fold-widget").first().click();
    await expect.poll(rows).toBeLessThan(all);
});

/**
 * ACE's background tokenizer (it runs a moment after a file is opened or
 * changed) says which rows it has done. ACE then forgets which rows from the
 * first of those can be folded, and only finds out again when it draws the
 * gutter: until then an arrow that is still there folded nothing. This says so
 * as the tokenizer does, to do it at a known moment.
 */
for (const drawn of ["before the gutter is drawn again", "when only rows out of sight were done"]) {
    test(`a fold arrow answers a click ${drawn}`, async ({ page }) => {
        await openProject(page, "scratch:");
        await openWith(page, "/arrows.js", "function f() {\n    g();\n}\n".repeat(100));
        await expect(page.locator("#editor0 .ace_fold-widget").first()).toBeVisible();
        await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().scrollToLine(150, false, false));
        const arrow = page.locator("#editor0 .ace_fold-widget.ace_start:visible").nth(3);
        await expect(arrow).toBeVisible();
        // The tokenizer's own run, so that it does not come in between
        await page.waitForTimeout(1500);
        const rows = () => page.evaluate(() =>
            window.zed!.getService("editor").getActiveSession().getScreenLength());
        const all = await rows();
        const tokenized = (last: number) => page.evaluate((last) =>
            window.zed!.getService("editor").getActiveSession()._signal("tokenizerUpdate", { data: { first: 0, last } }), last);
        if (drawn === "when only rows out of sight were done") {
            await tokenized(5);
            await page.waitForTimeout(100);
            await arrow.click();
        } else {
            // The click in the same turn as the news, so that no drawing comes between
            await arrow.evaluate((element) => {
                const { x, y, width, height } = element.getBoundingClientRect();
                const at = { bubbles: true, clientX: x + width / 2, clientY: y + height / 2, button: 0 };
                const session = window.zed!.getService("editor").getActiveSession();
                session._signal("tokenizerUpdate", { data: { first: 0, last: session.getLength() - 1 } });
                for (const type of ["mousedown", "mouseup", "click"]) {
                    element.dispatchEvent(new MouseEvent(type, at));
                }
            });
        }
        await expect.poll(rows).toBe(all - 2);
    });
}

test("completion: the popup, a word, and a snippet with its tab stops", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/complete.js", "var elephant = 1;\nvar elevator = 2;\nele");
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Tab");
    await expect(popup(page)).toContainText("elephant");
    await expect(popup(page)).toContainText("elevator");

    // Each row: an icon at the left edge, the word after it, all on one line
    const row = await popup(page).locator(".ace_line").filter({ hasText: "elephant" }).evaluate((line) => {
        const icon = line.querySelector("[class*=ace_icon_]")!;
        const box = icon.getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(line);
        const container = line.closest(".ace_autocomplete")!.getBoundingClientRect();
        const word = [...line.querySelectorAll("span")].find((span) => span.textContent)!.getBoundingClientRect();
        return {
            iconLeft: box.left - container.left, iconWidth: box.width,
            image: getComputedStyle(icon).backgroundImage,
            overlaps: word.left < box.right, sameLine: Math.abs(word.top - box.top) < 8
        };
    });
    expect(row.image).toContain("img/local.png");
    expect(row.iconWidth).toBe(14);
    expect(row.iconLeft).toBeGreaterThanOrEqual(0);
    expect(row.iconLeft).toBeLessThan(12);
    expect(row).toMatchObject({ overlaps: false, sameLine: true });

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(popup(page)).toHaveCount(0);
    expect((await text(page)).split("\n")[2]).toMatch(/^(elephant|elevator)$/);

    await page.keyboard.press("Enter");
    await page.keyboard.type("fn");
    await page.keyboard.press("Tab");
    await expect(popup(page)).toContainText("fn");
    await page.keyboard.press("Enter");
    await expect(popup(page)).toHaveCount(0);
    await page.keyboard.type("add");
    await page.keyboard.press("Tab");
    await page.keyboard.type("a, b");
    await page.keyboard.press("Tab");
    await page.keyboard.type("return a + b;");
    expect((await text(page)).split("\n").slice(3).join("\n")).toBe("function add(a, b) {\n    return a + b;\n}");
});

test("completion opens by itself after a trigger, and typing on narrows it", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/trigger.js", "var zebra = {};\n");
    await page.keyboard.press("Control+End");
    await page.keyboard.type("zebra.");
    await expect(popup(page)).toBeVisible();
    await page.keyboard.type("ze");
    await expect(popup(page)).toContainText("zebra");
    await expect(popup(page).locator(".ace_line").filter({ hasText: /\S/ })).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(popup(page)).toHaveCount(0);
    expect(await text(page)).toBe("var zebra = {};\nzebra.ze");
});

test("a macro is recorded and replayed, and cursors are aligned", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/macro.txt", "a = 1\nlong = 2\n\n");
    await moveTo(page, 0, 0);
    await runCommand(page, "Macro:Toggle Recording");
    await page.waitForTimeout(300);
    await page.keyboard.type("x");
    await page.keyboard.press("ArrowDown");
    await runCommand(page, "Macro:Toggle Recording");
    await page.waitForTimeout(300);
    await runCommand(page, "Macro:Replay");
    await expect.poll(() => text(page)).toBe("xa = 1\nlxong = 2\n\n");

    await openWith(page, "/align.txt", "a = 1\nlong = 2\n");
    await runCommand(page, "Cursor:Multiple:Add Below");
    await expect.poll(() => cursors(page)).toHaveLength(2);
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await runCommand(page, "Cursor:Multiple:Align cursors");
    await expect.poll(() => text(page)).toBe("a    = 1\nlong = 2\n");
});

test("completion while typing, if that is turned on", async ({ page }) => {
    await openProject(page, "scratch:");
    await writeUserConfig(page, '{"preferences": {"continuousCompletion": true}}');
    await openWith(page, "/continuous.js", "var elephant = 1;\n");
    await page.keyboard.press("Control+End");
    await page.keyboard.type("el", { delay: 60 });
    await expect(popup(page)).toContainText("elephant");
    await page.keyboard.press("Enter");
    await expect.poll(() => text(page)).toBe("var elephant = 1;\nelephant");
    await expect(popup(page)).toHaveCount(0);
});

test("the goto and command lists show icon, name and what is at the right", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/list.js", "function alpha() {}\n");
    await page.keyboard.press("Control+.");
    await page.locator("#gotoinput").pressSequentially("Select:All");
    const list = page.locator("#results .ace_autocomplete");
    const line = list.locator(".ace_line").filter({ hasText: "Select:All" }).first();
    await expect(line).toBeVisible();
    // ACE draws the list a frame or more after the key, and the line of a list for
    // less of the text goes when the next is drawn: only one command has all of it
    await expect(list.locator(".ace_line")).toHaveCount(1);
    // Drawn again with every key typed
    await expect(async () => {
        const seen = await line.evaluate((line) => {
            const list = line.closest("#results")!.getBoundingClientRect();
            const icon = line.querySelector("[class*=ace_icon_]")!;
            const key = [...line.querySelectorAll("span")].find((span) => /Ctrl-A/.test(span.textContent!))!;
            return {
                iconLeft: icon.getBoundingClientRect().left - list.left,
                image: getComputedStyle(icon).backgroundImage,
                keyFromRight: list.right - key.getBoundingClientRect().right,
                goto: document.querySelector("#goto")!.getBoundingClientRect().width - list.width
            };
        });
        expect(seen.image).toContain("img/action.png");
        expect(seen.iconLeft).toBeGreaterThanOrEqual(0);
        expect(seen.iconLeft).toBeLessThan(12);
        // At the right edge, beside the scroll bar if there is one
        expect(seen.keyFromRight).toBeGreaterThanOrEqual(0);
        expect(seen.keyFromRight).toBeLessThan(30);
        expect(Math.abs(seen.goto)).toBeLessThanOrEqual(2);
    }).toPass({ timeout: 5000 });
    // A click chooses. (ACE's own layer lies over the lines and takes it)
    await line.click({ force: true });
    await expect(page.locator("#goto")).toHaveCount(0);
    await expect.poll(() => cursors(page)).toEqual(["0,0,1,0"]);
});

test("vim keys", async ({ page }) => {
    await openProject(page, "scratch:");
    await writeUserConfig(page, '{"preferences": {"keybinding": "vim"}}');
    await openWith(page, "/vim.txt", "one two three\nfour five\nsix\n");
    await expect(page.locator("#editor0")).toHaveClass(/normal-mode/);
    await page.keyboard.type("dw");
    expect(await text(page)).toBe("two three\nfour five\nsix\n");
    await page.keyboard.type("jddp");
    expect(await text(page)).toBe("two three\nsix\nfour five\n");
    await page.keyboard.type("ggAend");
    await page.keyboard.press("Escape");
    expect(await text(page)).toBe("two threeend\nsix\nfour five\n");
    await page.keyboard.type("u");
    expect(await text(page)).toBe("two three\nsix\nfour five\n");
    await page.keyboard.type("ggciwONE");
    await page.keyboard.press("Escape");
    await page.keyboard.type("yyGP");
    expect(await text(page)).toBe("ONE three\nsix\nfour five\nONE three\n");
    await page.keyboard.type("gg/");
    await page.waitForTimeout(500);
    await page.keyboard.type("five");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(500);
    await page.keyboard.type("x");
    expect(await text(page)).toBe("ONE three\nsix\nfour ive\nONE three\n");
    // The prompt at the bottom takes the keyboard, and gives it back, a moment later
    await page.waitForTimeout(500);
    await page.keyboard.type(":");
    await page.waitForTimeout(500);
    await page.keyboard.type("%s/three/3/g");
    await page.keyboard.press("Enter");
    await expect.poll(() => text(page)).toBe("ONE 3\nsix\nfour ive\nONE 3\n");
    // The editor's own keys go on working, once it has the keyboard back
    await page.waitForTimeout(500);
    await page.keyboard.press("Control+e");
    await expect(page.locator("#gotoinput")).toBeVisible();
    await page.keyboard.press("Escape");
});

test("a saved wish for the emacs keys, which are gone, gives the usual ones without a complaint", async ({ page, request }) => {
    const logged: string[] = [];
    page.on("console", (message) => logged.push(`${message.type()}: ${message.text()}`));
    await openProject(page, "scratch:");
    await writeUserConfig(page, '{"preferences": {"keybinding": "emacs", "tabSize": 2}}');
    await page.reload();
    await waitForProject(page);
    await openWith(page, "/keys.txt", "one two\nthree\n");
    expect(await page.evaluate(() => {
        const config = window.zed!.getService("config");
        return [config.getPreference("keybinding"), config.getPreference("tabSize")];
    })).toEqual(["zed", 2]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("x");
    expect(await text(page)).toBe("one two\nxthree\n");
    await page.keyboard.press("Control+z");
    expect(await text(page)).toBe("one two\nthree\n");
    expect(await page.evaluate(() => window.zed!.getService("command").lookup("Configuration:Preferences:KeyBinding:Emacs"))).toBeFalsy();
    expect((await request.get("/ace/keybinding-emacs.js")).status()).toBe(404);
    expect(logged.filter((line) => /^(error|warning)/.test(line))).toEqual([]);
});

test("the theme changes the editor's colours, and the token colours come from it", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/theme.js", "// note\nvar x = 'text';\n");
    const colors = () => page.evaluate(() => {
        const of = (selector: string) => getComputedStyle(document.querySelector("#editor0 " + selector)!);
        return [getComputedStyle(document.body).backgroundColor, of(".ace_comment").color, of(".ace_string").color,
            of(".ace_gutter").color].join(" ");
    });
    const seen = new Set<string>();
    for (const theme of ["zed_dark", "chrome", "monokai"]) {
        await page.evaluate((theme) => window.zed!.getService("config").setPreference("editorTheme", theme), theme);
        await expect.poll(colors).not.toBe([...seen].at(-1) ?? "");
        await page.waitForTimeout(200);
        const now = await colors();
        const [background, comment, string] = now.split(/ (?=rgb)/);
        expect(new Set([background, comment, string]).size, now).toBe(3);
        seen.add(now);
    }
    expect(seen.size).toBe(3);
});

test("the document, cursor, scrolling and undo history are there after a reload", async ({ page }) => {
    await openProject(page, "scratch:");
    const content = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    await openWith(page, "/restore.txt", content);
    await moveTo(page, 150, 0);
    await page.keyboard.type("first ");
    // A pause: another step to undo
    await page.waitForTimeout(2200);
    await page.keyboard.press("End");
    await page.keyboard.type(" second");
    const typed = await text(page);
    await page.waitForTimeout(2200);
    await page.keyboard.press("Enter");
    // ACE notes a step a moment after it was made
    await page.waitForTimeout(500);
    await page.keyboard.press("Control+z");
    expect(await text(page)).toBe(typed);
    await waitForSave(page);
    // The state is written every 2.5 seconds
    await page.waitForTimeout(6000);

    await page.reload();
    await waitForProject(page);
    await expect.poll(() => activeSession(page).then((s) => s.filename)).toBe("/restore.txt");
    expect(await text(page)).toBe(typed);
    expect(await cursors(page)).toEqual([`150,${"first line 150 second".length},150,${"first line 150 second".length}`]);
    await page.keyboard.press("Control+Shift+z");
    expect(await text(page)).toBe(typed.replace("second\n", "second\n\n"));
    for (let i = 0; i < 10 && await text(page) !== content; i++) {
        await page.keyboard.press("Control+z");
    }
    expect(await text(page)).toBe(content);
    // And new changes go on top of it
    await page.keyboard.type("new");
    await page.waitForTimeout(500);
    await page.keyboard.press("Control+z");
    expect(await text(page)).toBe(content);
});

test("undo history saved by the releases with the ACE of 2015 still works", async ({ page }) => {
    const recorded = JSON.parse(readFileSync(path.join(import.meta.dirname, "saved_state_2015.json"), "utf8"));
    await openProject(page, "scratch:");
    await page.evaluate(async ({ files, state }) => {
        const fs = window.zed!.getService("fs");
        for (const [name, content] of Object.entries(files)) {
            await fs.writeFile(name, content);
        }
        await fs.writeFile("/.zedstate", JSON.stringify(state));
    }, recorded);
    // Converting it is nothing to warn of
    const logged: string[] = [];
    page.on("console", (message) => logged.push(`${message.type()}: ${message.text()}`));
    await page.reload();
    await waitForProject(page);
    for (const [file, original] of [["/typed.js", "var a = 1;\nvar b = 2;\n"], ["/lines.txt", "1\r\n2\r\n3\r\n4\r\n5"]] as const) {
        const saved = recorded.state["session.open"][file];
        await gotoFile(page, file);
        expect(await text(page), file).toBe(recorded.files[file]);
        expect(await steps(page), file).toHaveLength(saved.undo.length);
        for (let i = 0; i < saved.undo.length; i++) {
            await page.keyboard.press("Control+z");
        }
        expect((await text(page)).replace(/\r\n/g, "\n"), file).toBe(original.replace(/\r\n/g, "\n"));
        for (let i = 0; i < saved.undo.length; i++) {
            await page.keyboard.press("Control+y");
        }
        expect(await text(page), file).toBe(recorded.files[file]);
    }
    expect(logged.filter((line) => /^(error|warning)/.test(line))).toEqual([]);
});

test("a state that does not fit the file, or makes no sense, costs the history and nothing else", async ({ page }) => {
    await openProject(page, "scratch:");
    await page.evaluate(async () => {
        const fs = window.zed!.getService("fs");
        const at = (row: number, column: number) => ({ row, column });
        const place = { scrollTop: 0, scrollLeft: 0, selection: { start: at(1, 1), end: at(1, 1) }, lastUse: 1 };
        await fs.writeFile("/changed.txt", "changed elsewhere\nsince then\n");
        await fs.writeFile("/nonsense.txt", "text\n");
        await fs.writeFile("/.zedstate", JSON.stringify({
            "session.current": ["/changed.txt"],
            "session.open": {
                "/changed.txt": { ...place, undo: [], redo: [], history: { format: 2, redo: [],
                    undo: [[{ action: "insert", start: at(40, 0), end: at(40, 3), lines: ["abc"] }]] } },
                "/nonsense.txt": { ...place, undo: [[{ group: "doc", deltas: [{ action: "insertText" }] }], 7], redo: "x" }
            }
        }));
    });
    await page.reload();
    await waitForProject(page);
    await expect.poll(() => text(page)).toBe("changed elsewhere\nsince then\n");
    await page.keyboard.press("Control+z");
    expect(await text(page)).toBe("changed elsewhere\nsince then\n");
    expect(await cursors(page)).toEqual(["1,1,1,1"]);
    await gotoFile(page, "/nonsense.txt");
    expect(await text(page)).toBe("text\n");
    // One word, which is one step
    await page.keyboard.type("more");
    await page.keyboard.press("Control+z");
    expect(await text(page)).toBe("text\n");
});

test("folding does not stop the state from being saved", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/folded.js", "function a() {\n    b();\n}\nc();\n");
    await runCommand(page, "Fold:Fold All");
    await expect(page.locator("#editor0 .ace_fold")).toHaveCount(1);
    // Takes the fold with it
    await page.keyboard.press("Control+a");
    await page.keyboard.type("d");
    await expect.poll(() => text(page)).toBe("d");
    await waitForSave(page);
    await page.waitForTimeout(3500);
    const saved = await page.evaluate(() => window.zed!.getService("fs").readFile("/.zedstate"));
    expect(saved).toContain("/folded.js");
    expect(saved).toContain("function a");
});

test("a file of 1 MB opens, and can be edited at its end", async ({ page }, testInfo) => {
    await openProject(page, "scratch:");
    const lines = Array.from({ length: 17_500 }, (_, i) => `function name${i}(a, b) { return a * ${i} + b; } // ${i}`);
    const content = lines.join("\n") + "\n";
    expect(content.length).toBeGreaterThan(950_000);
    await writeFile(page, "fs", "/large.js", content);
    const start = Date.now();
    await gotoFile(page, "/large.js");
    expect((await text(page)).length).toBe(content.length);
    const opened = Date.now();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("var last;");
    expect((await text(page)).slice(content.length)).toBe("var last;");
    console.log(`1 MB, ${testInfo.project.name}: open ${opened - start} ms, go to the end and type 9 characters ${Date.now() - opened} ms`);
    await waitForSave(page);
    for (let i = 0; i < 3 && await text(page) !== content; i++) {
        await page.keyboard.press("Control+z");
    }
    expect(await text(page)).toBe(content);
    await expect(page.locator("#editor0 .ace_line").first()).toBeVisible();
});

test("every shipped mode loads its highlighter, and every mode that the ACE of 2015 had", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/modes.txt", "a = 'b' # c\n<d e=\"f\">1</d>\n");
    const result = await page.evaluate(async (files) => {
        const modes = window.zed!.getService("modes");
        const session = window.zed!.getService("editor").getActiveSession();
        const failed: string[] = [];
        for (const name of modes.allModes() as string[]) {
            const wanted = modes.get(name).highlighter as string;
            modes.setSessionMode(session, name);
            const until = Date.now() + 10_000;
            while (session.getMode().$id !== wanted && Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            const tokens = [0, 1].flatMap((row) => session.getTokens(row));
            if (session.getMode().$id !== wanted || !tokens.length) {
                failed.push(`${name}: ${wanted}, has ${session.getMode().$id}`);
            }
        }
        // And those that only somebody's own configuration names
        for (const file of files) {
            const wanted = "ace/mode/" + file;
            session.setMode(wanted);
            const until = Date.now() + 10_000;
            while (session.getMode().$id !== wanted && Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            if (session.getMode().$id !== wanted) {
                failed.push(`${wanted}: has ${session.getMode().$id}`);
            }
        }
        return { count: modes.allModes().length as number, failed };
    }, MODES_2015);
    expect(result.failed).toEqual([]);
    expect(result.count).toBeGreaterThan(110);
});

test("ACE itself starts no workers: the editor does, for what is on screen", async ({ page, request }) => {
    await openProject(page, "scratch:");
    // Modes for which ACE has a worker, before and after the mode is set
    await openWith(page, "/worker.js", "var = ;\n");
    await openWith(page, "/worker.css", "a { b }\n");
    await openWith(page, "/worker.json", "{ a }\n");
    const own = () => page.workers().map((worker) => worker.url()).filter((url) => !/sandbox\.|^blob:null/.test(url));
    await expect.poll(own).toEqual([expect.stringMatching(/\/ace\/worker-json\.js$/)]);
    const running = await page.evaluate(() => Object.values(window.zed!.getService("session_manager").getSessions())
        .filter((session: any) => session.getUseWorker() || session.$worker).length);
    expect(running).toBe(0);
    expect((await request.get("/ace/worker-base.js")).status()).toBe(404);
    expect((await request.get("/ace/mode-javascript.js")).status()).toBe(200);
    expect(await (await request.get("/ace/LICENSE")).text()).toContain("Ajax.org B.V.");
    expect(await (await request.get("/checkers/LICENSES.txt")).text()).toContain("@babel/parser");
});

test("zed/session changes text as it always did, also past the ends", async ({ page }) => {
    await openProject(page, "scratch:");
    await openWith(page, "/api.txt", "");
    const start = "one\ntwo\nthree\nfour";
    const results = await runInSandbox(page, `
        var session = require("zed/session");
        var calls = ${JSON.stringify(Object.keys(API_RESULTS))};
        return calls.reduce(function(before, call) {
            return before.then(function(results) {
                return session.setText(info.path, ${JSON.stringify(start)}).then(function() {
                    return new Function("session", "path", "return session." + call.replace("(", "(path, ").replace(", )", ")"))(session, info.path);
                }).then(function(answer) {
                    return session.getText(info.path).then(function(text) {
                        results[call] = answer === undefined || answer === null ? text : [answer, text];
                        return results;
                    });
                }, function(err) {
                    results[call] = "error";
                    return results;
                });
            });
        }, Promise.resolve({}));`);
    expect(results).toEqual(API_RESULTS);
});

const API_RESULTS: Record<string, unknown> = {
    // An answer is followed by the text, as it then is
    "insert({row: 1, column: 1}, 'X')": "one\ntXwo\nthree\nfour",
    "insert({row: 1, column: 1}, 'X\\nY\\nZ')": "one\ntX\nY\nZwo\nthree\nfour",
    "insert({row: 1, column: 1}, 'X\\r\\nY')": "one\ntX\nYwo\nthree\nfour",
    "insert({row: 9, column: 9}, 'X')": "one\ntwo\nthree\nfourX",
    "insert({row: 0, column: 9}, 'X')": "oneX\ntwo\nthree\nfour",
    "append('X')": "one\ntwo\nthree\nfourX",
    "append('\\nX')": "one\ntwo\nthree\nfour\nX",
    "removeLines(0, 1)": "three\nfour",
    "removeLines(1, 1)": "one\nthree\nfour",
    "removeLines(1, 2)": "one\nfour",
    "removeLines(3, 3)": "one\ntwo\nthree",
    "removeLines(2, 9)": "one\ntwo\n",
    "removeLines(9, 9)": "one\ntwo\nthree\nfour",
    "removeLines(2, 1)": "one\ntwo\nthree\nfour",
    "removeInLine(1, 0, 2)": "one\no\nthree\nfour",
    "removeInLine(1, 1, 9)": "one\nt\nthree\nfour",
    "removeInLine(1, 5, 9)": "one\ntwo\nthree\nfour",
    "replaceRange({start: {row: 0, column: 1}, end: {row: 2, column: 2}}, 'X')": "oXree\nfour",
    "replaceRange({start: {row: 2, column: 1}, end: {row: 9, column: 2}}, 'X')": "one\ntwo\ntX",
    "replaceRange({start: {row: 0, column: 0}, end: {row: 0, column: 3}}, 'one')": "one\ntwo\nthree\nfour",
    "getTextRange({row: 0, column: 1}, {row: 2, column: 2})": ["ne\ntwo\nth", "one\ntwo\nthree\nfour"],
    "getTextRange({row: 2, column: 1}, {row: 9, column: 2})": ["hree\nfour", "one\ntwo\nthree\nfour"],
    "getTextRange({row: 0, column: 1}, {row: 0, column: 99})": ["ne", "one\ntwo\nthree\nfour"],
    "getAllLines()": [["one", "two", "three", "four"], "one\ntwo\nthree\nfour"]
};

const MODES_2015 = (`
    abap abc actionscript ada apache_conf applescript asciidoc assembly_x86 autohotkey batchfile c9search
    c_cpp cirru clojure cobol coffee coldfusion csharp css curly d dart diff django dockerfile dot eiffel ejs
    elixir elm erlang forth ftl gcode gherkin gitignore glsl golang groovy haml handlebars haskell haxe html
    html_ruby ini io jack jade java javascript json jsoniq jsp jsx julia latex less liquid lisp livescript
    logiql lsl lua luapage lucene makefile markdown mask matlab mel mushcode mysql nix objectivec ocaml pascal
    perl pgsql php plain_text powershell praat prolog properties protobuf python r rdoc rhtml ruby rust sass
    scad scala scheme scss sh sjs smarty snippets soy_template space sql stylus svg tcl tex text textile toml
    twig typescript vala vbscript velocity verilog vhdl xml xquery yaml
`).trim().split(/\s+/);
