/** The undo history in the saved state of a project */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { restoreHistory, saveHistory, type Step } from "../app/js/lib/undo_history.ts";
import type { SessionDelta } from "../app/types/ace";

const insert = (row: number, column: number, ...lines: string[]): SessionDelta => ({
    action: "insert", start: { row, column }, lines,
    end: { row: row + lines.length - 1, column: lines.at(-1)!.length + (lines.length === 1 ? column : 0) }
});
const remove = (row: number, column: number, ...lines: string[]): SessionDelta =>
    ({ ...insert(row, column, ...lines), action: "remove" });

/** The text after undoing every step, by a second, simpler implementation: on one string. */
function undone(text: string, steps: readonly Step[]): string {
    for (const step of [...steps].reverse()) {
        for (const { action, start, lines } of [...step].reverse()) {
            const at = text.split("\n").slice(0, start.row).join("\n").length + (start.row ? 1 : 0) + start.column;
            const changed = lines.join("\n");
            if (action === "insert") {
                expect(text.slice(at, at + changed.length)).toBe(changed);
                text = text.slice(0, at) + text.slice(at + changed.length);
            } else {
                text = text.slice(0, at) + changed + text.slice(at);
            }
        }
    }
    return text;
}

const recorded = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../tests/saved_state_2015.json"), "utf8"));

test("the history saved with the ACE of 2015 is converted, back to the original text", () => {
    const originals: Record<string, string> = {
        "/typed.js": "var a = 1;\nvar b = 2;\n",
        "/lines.txt": "1\n2\n3\n4\n5"
    };
    for (const [file, original] of Object.entries(originals)) {
        const state = recorded.state["session.open"][file];
        const text: string = recorded.files[file].replace(/\r\n/g, "\n");
        const { undo, redo } = restoreHistory(state, text.split("\n"));
        expect(undo, file).toHaveLength(state.undo.length);
        expect(redo, file).toHaveLength(state.redo.length);
        expect(undone(text, undo), file).toBe(original);
    }
});

test("what is saved is what is restored, without folds and with the latest 25 steps", () => {
    const steps = Array.from({ length: 30 }, (_, i) => [insert(0, i, "x")]);
    const fold: any = { action: "removeFolds", folds: [] };
    // ACE's own objects refer to each other in circles
    fold.folds.push({ fold });
    const saved = saveHistory({ undo: [...steps.slice(0, 29), [fold, ...steps[29]!]], redo: [[insert(0, 30, "", "y")], [fold]] });
    const { undo, redo } = restoreHistory({ history: JSON.parse(JSON.stringify(saved)), undo: [], redo: [] }, ["x".repeat(30)]);
    expect(undo).toEqual(steps.slice(5));
    expect(redo).toEqual([[insert(0, 30, "", "y")]]);
});

test("steps are kept only as far back as they fit the text", () => {
    const history = { format: 2, undo: [[insert(0, 0, "old")], [remove(0, 3, "!")], [insert(0, 3, " new")]], redo: [[insert(5, 0, "x")], [insert(0, 0, "y")]] };
    // The start was changed by something else: the first step no longer fits
    const { undo, redo } = restoreHistory({ history }, ["odd new"]);
    expect(undo).toEqual(history.undo.slice(1));
    expect(redo).toEqual([[insert(0, 0, "y")]]);
    expect(restoreHistory({ history }, ["other"])).toMatchObject({ undo: [] });
});

test("anything else in the state file is no history, and no error", () => {
    const at = { row: 0, column: 0 };
    for (const steps of [undefined, null, 7, "x", {}, [null], [7], [[null]], [[{}]], [["x"]],
        [[{ group: "doc" }]], [[{ group: "doc", deltas: [null] }]],
        [[{ group: "doc", deltas: [{ action: "insertText", range: { start: at }, text: "a" }] }]],
        [[{ action: "insert", start: { row: -1, column: 0 }, end: at, lines: [""] }]],
        [[{ action: "insert", start: at, end: { row: 1e9, column: 0 }, lines: ["a"] }]],
        [[{ action: "insert", start: at, end: { row: 0, column: 1 }, lines: [7] }]],
        [[{ action: "remove", start: { row: 0, column: 9 }, end: { row: 0, column: 10 }, lines: ["a"] }]]]) {
        for (const state of [{ undo: steps, redo: steps }, { history: { format: 2, undo: steps, redo: steps } }]) {
            expect(restoreHistory(state, ["text"]), JSON.stringify(state)).toEqual({ undo: [], redo: [] });
        }
    }
    expect(restoreHistory(undefined, ["text"])).toEqual({ undo: [], redo: [] });
});

test("a history of large steps in a large file is read in reasonable time", () => {
    const lines = Array.from({ length: 200_000 }, (_, i) => `line ${i}`);
    const whole = { start: { row: 0, column: 0 }, end: { row: lines.length - 1, column: lines.at(-1)!.length }, lines };
    const everything = [{ action: "remove", ...whole }, { action: "insert", ...whole }];
    const start = performance.now();
    const { undo } = restoreHistory({ history: { format: 2, undo: Array.from({ length: 25 }, () => everything), redo: [] } }, lines);
    expect(undo).toHaveLength(25);
    expect(performance.now() - start).toBeLessThan(10_000);
});
