/**
 * The change from one text to another as a few small edits, so that what others
 * type elsewhere in the file at the same time survives.
 */

export interface TextEdit {
    /** Position in the old text, in UTF-16 units */
    at: number;
    remove: number;
    insert: string;
}

/** Lines that may differ before the search for a small change is given up */
const MAX_DISTANCE = 1000;

/** Whether the text may not be cut at `at`: between \r and \n, or inside a character */
function joined(text: string, at: number): boolean {
    const before = text.charCodeAt(at - 1);
    const after = text.charCodeAt(at);
    return before === 13 && after === 10 || before >= 0xd800 && before < 0xdc00 && after >= 0xdc00 && after < 0xe000;
}

/** The one edit left when the equal beginning and end are taken away, or null. */
function trimmed(before: string, after: string, at: number): TextEdit | null {
    if (before === after) {
        return null;
    }
    const shorter = Math.min(before.length, after.length);
    let start = 0;
    while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) {
        start++;
    }
    // A cut inside a character would leave two broken halves, for others too
    while (start && (joined(before, start) || joined(after, start))) {
        start--;
    }
    let end = 0;
    while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) {
        end++;
    }
    while (end && (joined(before, before.length - end) || joined(after, after.length - end))) {
        end--;
    }
    return { at: at + start, remove: before.length - start - end, insert: after.slice(start, after.length - end) };
}

/**
 * Edits in the order of the text, not touching each other. First the lines that
 * differ (Myers' algorithm), then the characters inside each group of them.
 */
export function textEdits(before: string, after: string): TextEdit[] {
    const whole = trimmed(before, after, 0);
    if (!whole) {
        return [];
    }
    if (!whole.remove || !whole.insert) {
        return [whole];
    }
    // Whole lines around the part that differs
    const from = whole.at ? before.lastIndexOf("\n", whole.at - 1) + 1 : 0;
    const next = before.indexOf("\n", whole.at + whole.remove);
    const tail = next < 0 ? 0 : before.length - next - 1;
    const old = lines(before.slice(from, before.length - tail));
    const now = lines(after.slice(from, after.length - tail));
    const groups = differingLines(old, now);
    if (!groups) {
        return [whole];
    }
    const edits: TextEdit[] = [];
    let at = from;
    let line = 0;
    for (const [oldFrom, oldTo, newFrom, newTo] of groups) {
        for (; line < oldFrom; line++) {
            at += old[line]!.length;
        }
        const part = old.slice(oldFrom, oldTo).join("");
        const edit = trimmed(part, now.slice(newFrom, newTo).join(""), at);
        if (edit) {
            edits.push(edit);
        }
    }
    return edits;
}

function lines(text: string): string[] {
    return text.match(/[^\n]*\n|[^\n]+/g) ?? [];
}

type Group = [oldFrom: number, oldTo: number, newFrom: number, newTo: number];

/** Groups of lines that differ, or null if there are too many. */
function differingLines(old: string[], now: string[]): Group[] | null {
    const max = Math.min(old.length + now.length, MAX_DISTANCE);
    // reach[k]: how far the best way on diagonal k gets in `old`
    const reach = new Int32Array(2 * max + 3);
    const steps: Int32Array[] = [];
    const middle = max + 1;
    let found = false;
    for (let distance = 0; distance <= max && !found; distance++) {
        steps.push(reach.slice(middle - distance - 1, middle + distance + 2));
        for (let k = -distance; k <= distance; k += 2) {
            const down = k === -distance || k !== distance && reach[middle + k - 1]! < reach[middle + k + 1]!;
            let x = down ? reach[middle + k + 1]! : reach[middle + k - 1]! + 1;
            while (x < old.length && x - k < now.length && old[x] === now[x - k]) {
                x++;
            }
            reach[middle + k] = x;
            if (x >= old.length && x - k >= now.length) {
                found = true;
                break;
            }
        }
    }
    if (!found) {
        return null;
    }
    // Back along the way that was found, from the end
    const groups: Group[] = [];
    let x = old.length;
    let y = now.length;
    for (let distance = steps.length - 1; distance > 0; distance--) {
        const saved = steps[distance]!;
        const at = (k: number) => saved[k + distance + 1]!;
        const k = x - y;
        const down = k === -distance || k !== distance && at(k - 1) < at(k + 1);
        const fromX = down ? at(k + 1) : at(k - 1);
        const fromY = fromX - (down ? k + 1 : k - 1);
        const [toX, toY] = down ? [fromX, fromY + 1] : [fromX + 1, fromY];
        const last = groups[0];
        if (last && last[0] === toX && last[2] === toY) {
            last[0] = fromX;
            last[2] = fromY;
        } else {
            groups.unshift([fromX, toX, fromY, toY]);
        }
        x = fromX;
        y = fromY;
    }
    return groups;
}

export type LineBreak = "\n" | "\r\n" | "\r";

/** The line break of the first line, which is the one an editor goes on using. */
export function lineBreak(text: string): LineBreak | null {
    return (/\r\n|\r|\n/.exec(text)?.[0] ?? null) as LineBreak | null;
}

export function withLineBreaks(text: string, wanted: LineBreak): string {
    return text.replace(/\r\n|\r|\n/g, wanted);
}

/** Whether the text has one kind of line break only. */
export function hasOneLineBreak(text: string): boolean {
    const wanted = lineBreak(text);
    return !wanted || withLineBreaks(text, wanted) === text;
}

/** Half characters cannot be sent: the other side would get other text than ours. */
export function wellFormed(text: string): string {
    return text.replace(/\p{Surrogate}/gu, "\ufffd");
}
