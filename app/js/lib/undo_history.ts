/**
 * The undo history of a document, as `/.zedstate` keeps it.
 *
 * What comes out of the file is not trusted: it may have been written by the
 * version of the editor that had the ACE of 2015 (whose steps look different
 * and are converted here), the file may have changed since without the editor,
 * and a project can bring any `.zedstate` it likes. So every step is tried out
 * on a copy of the text, and only those that fit it are kept. The document
 * itself is not touched.
 */
import type { Position, SessionDelta } from "../../types/ace";

/** Changes that are undone together. The first has the number of the step. */
export type Step = SessionDelta[];

/** What this version saves. */
export interface SavedHistory {
    format: 2;
    undo: Step[];
    redo: Step[];
}

/** The steps to undo and to redo; the last is the next in turn. */
export interface History {
    undo: Step[];
    redo: Step[];
}

/** Most steps that are saved, of each. */
const MAX_STEPS = 25;

/** The latest steps of a history, without what cannot be saved (folds). */
export function saveHistory({ undo, redo }: { undo: readonly unknown[][]; redo: readonly unknown[][] }): SavedHistory {
    const latest = (steps: readonly unknown[][]) => steps.slice(-MAX_STEPS)
        .map((step) => step.filter(isDelta).map(copy))
        .filter((step) => step.length);
    return { format: 2, undo: latest(undo), redo: latest(redo) };
}

/**
 * The saved steps that fit a document of these `lines`. `saved` is what the
 * state file has for the document: a `history` as made by {@link saveHistory},
 * or the `undo` and `redo` of the version with the ACE of 2015.
 */
export function restoreHistory(saved: unknown, lines: readonly string[]): History {
    const state = record(saved);
    const history = record(state.history);
    const { undo, redo } = history.format === 2 ? history : state;
    return {
        undo: fitting(undo, lines, (delta) => ({ ...delta, action: delta.action === "insert" ? "remove" : "insert" }), true),
        redo: fitting(redo, lines, (delta) => delta, false)
    };
}

/**
 * Takes the steps in the order in which they would be used, as long as they
 * fit. `effect` is the change that using one makes; undoing goes backwards.
 */
function fitting(steps: unknown, lines: readonly string[], effect: (delta: SessionDelta) => SessionDelta,
    backwards: boolean): Step[] {
    const kept: Step[] = [];
    if (!Array.isArray(steps)) {
        return kept;
    }
    let text = [...lines];
    for (const saved of steps.slice(-MAX_STEPS).reverse()) {
        const step = Array.isArray(saved) ? readStep(saved) : null;
        if (!step) {
            break;
        }
        for (const delta of backwards ? [...step].reverse() : step) {
            const next = apply(text, effect(delta));
            if (!next) {
                return kept;
            }
            text = next;
        }
        if (step.length) {
            kept.unshift(step);
        }
    }
    return kept;
}

/** A saved step in today's form, or null if it is not one. */
function readStep(saved: readonly unknown[]): Step | null {
    const step: Step = [];
    for (const part of saved) {
        // 2015: groups of changes to the text or to the folds
        const { group, deltas } = record(part);
        const changes = group === undefined ? [part] : group === "doc" && Array.isArray(deltas) ? deltas : [];
        for (const change of changes) {
            const delta = isDelta(change) ? copy(change) : fromOldDelta(change);
            if (!delta) {
                return null;
            }
            step.push(delta);
        }
    }
    return step;
}

/** A change as the ACE of 2015 described it: of text in or between lines, or of whole lines. */
function fromOldDelta(value: unknown): SessionDelta | null {
    const { action, range, text, lines } = record(value);
    const { start, end } = record(range);
    const match = /^(insert|remove)(Text|Lines)$/.exec(String(action));
    const changed = match?.[2] === "Text" ? typeof text === "string" && text.split(/\r\n|\r|\n/) :
        // The line break after the last of them went with it
        isLines(lines) && [...lines, ""];
    const delta = { action: match?.[1], start, end, lines: changed };
    return isDelta(delta) ? copy(delta) : null;
}

function record(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function isLines(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((line) => typeof line === "string");
}

function isPosition(value: unknown): value is Position {
    const { row, column } = record(value);
    return Number.isSafeInteger(row) && Number.isSafeInteger(column) && row as number >= 0 && column as number >= 0;
}

/** Whether it is a change of the text whose lines fill exactly its range. */
function isDelta(value: unknown): value is SessionDelta {
    const { action, start, end, lines } = record(value);
    return (action === "insert" || action === "remove") && isPosition(start) && isPosition(end) &&
        isLines(lines) && lines.length > 0 && end.row - start.row === lines.length - 1 &&
        end.column === lines.at(-1)!.length + (lines.length === 1 ? start.column : 0);
}

function copy({ action, start, end, lines }: SessionDelta): SessionDelta {
    return {
        action,
        start: { row: start.row, column: start.column },
        end: { row: end.row, column: end.column },
        lines: [...lines]
    };
}

/** `text` (which is used up) after the change, or null if the change does not fit it. */
function apply(text: string[], { action, start, end, lines }: SessionDelta): string[] | null {
    const first = text[start.row];
    if (first === undefined || start.column > first.length) {
        return null;
    }
    const before = first.slice(0, start.column);
    if (action === "insert") {
        const after = first.slice(start.column);
        const inserted = [...lines];
        inserted[0] = before + inserted[0];
        inserted[inserted.length - 1] += after;
        return replaceRows(text, start.row, 1, inserted);
    }
    const last = text[end.row];
    if (last === undefined || lines.some((line, i) => line !== text[start.row + i]!.slice(
        i === 0 ? start.column : 0, i === lines.length - 1 ? end.column : undefined))) {
        return null;
    }
    return replaceRows(text, start.row, lines.length, [before + last.slice(end.column)]);
}

function replaceRows(text: string[], row: number, count: number, rows: string[]): string[] {
    if (rows.length === count) {
        rows.forEach((line, i) => {
            text[row + i] = line;
        });
        return text;
    }
    // Not splice(...rows): a call takes only so many arguments
    return text.slice(0, row).concat(rows, text.slice(row + count));
}
