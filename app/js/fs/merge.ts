/**
 * Line based three-way merge, used when a file changed on disk while the editor
 * held unsaved changes. Adapted from aceedit's `src/client/fs/diff.ts`
 * (`diff` and `merge3`), which works on characters: here the unit is a line,
 * and two changes must be separated by at least one unchanged line, so that two
 * edits of the same or of neighbouring lines are never combined silently.
 */
import type { LineChange } from "../../types/fs";

/**
 * The smallest single block of lines that turns `a` into `b`: what is left
 * after the common lines at the start and at the end. Null when equal.
 */
export function diffLines(a: readonly string[], b: readonly string[]): LineChange | null {
    const max = Math.min(a.length, b.length);
    let start = 0;
    while (start < max && a[start] === b[start]) {
        start++;
    }
    if (start === a.length && start === b.length) {
        return null;
    }
    let end = 0;
    while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) {
        end++;
    }
    return { start, remove: a.length - start - end, lines: b.slice(start, b.length - end) };
}

/** `lines` with `change` made to it */
export function applyLines(lines: readonly string[], change: LineChange | null): string[] {
    if (!change) {
        return lines.slice();
    }
    return [...lines.slice(0, change.start), ...change.lines, ...lines.slice(change.start + change.remove)];
}

/** Splits text into lines the way the editor does */
export function splitLines(text: string): string[] {
    return text.split(/\r\n|\r|\n/);
}

// Which line break a text uses, or null if it has none
function lineBreak(text: string): string | null {
    const found = /\r\n|\r|\n/.exec(text);
    return found ? found[0] : null;
}

/**
 * Merges what somebody else did to a file (`base` to `theirs`) into the
 * editor's version (`mine`). Returns the change to make to the lines of `mine`,
 * null if `mine` already has everything, or "conflict" if the two cannot be
 * combined without guessing: the changes touch, or the other side changed the
 * kind of line break.
 */
export function mergeLines(base: string, mine: string, theirs: string): LineChange | null | "conflict" {
    const before = lineBreak(base);
    const after = lineBreak(theirs);
    if (before !== null && after !== null && before !== after) {
        return "conflict";
    }
    const baseLines = splitLines(base);
    const mineLines = splitLines(mine);
    const theirLines = splitLines(theirs);
    const t = diffLines(baseLines, theirLines);
    if (!t) {
        return null;
    }
    const o = diffLines(baseLines, mineLines);
    if (!o) {
        return t;
    }
    if (!diffLines(mineLines, theirLines)) {
        return null;
    }
    // Their change is entirely before ours: positions are unchanged
    if (t.start + t.remove < o.start) {
        return t;
    }
    // Entirely after ours: shifted by what we added or removed
    if (t.start > o.start + o.remove) {
        return { ...t, start: t.start + o.lines.length - o.remove };
    }
    return "conflict";
}
