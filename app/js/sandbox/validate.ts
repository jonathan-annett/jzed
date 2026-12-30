/**
 * Checks on the arguments of `zed/*` calls. Extension code is hostile input:
 * what arrives has been through structured cloning, so it holds no functions
 * and no getters, but any type can stand in any place.
 *
 * A check returns the value to use, or throws a {@link BadArgument}.
 */

/** Thrown for an argument of the wrong type or size. */
export class BadArgument extends Error {}

/** Checks one value and gives it its type. */
export type Check<T> = (value: unknown) => T;

/** Longest text that may be handed over in one piece, in characters. */
export const MAX_TEXT = 50_000_000;

function fail(expected: string): never {
    throw new BadArgument("expected " + expected);
}

/** A string of at most `max` characters. */
export function text(max: number = MAX_TEXT): Check<string> {
    return (value) => typeof value === "string" && value.length <= max ? value :
        fail(`a string of at most ${max} characters`);
}

/** A file path or document name. */
export const path: Check<string> = (value) =>
    typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0") ? value : fail("a path");

/** A path, or nothing for the active document. */
export const sessionPath: Check<string | undefined> = (value) =>
    value === undefined || value === null || value === "" ? undefined : path(value);

/** A finite number between `min` and `max`. */
export function number(min = -Number.MAX_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): Check<number> {
    return (value) => typeof value === "number" && value >= min && value <= max ? value :
        fail(`a number from ${min} to ${max}`);
}

/** A row, column or character offset. */
export const index: Check<number> = number(0);

/** Anything, read as a boolean, as the calls always did. */
export const flag: Check<boolean> = (value) => Boolean(value);

/** The inner check, or `undefined` if the value is missing or `null`. */
export function optional<T>(check: Check<T>): Check<T | undefined> {
    return (value) => value === undefined || value === null ? undefined : check(value);
}

/** An array of at most `max` elements. */
export function list<T>(check: Check<T>, max = 1_000_000): Check<T[]> {
    return (value) => Array.isArray(value) && value.length <= max ? Array.from(value, (item) => check(item)) :
        fail("a list");
}

/** A plain object. */
export const record: Check<Record<string, unknown>> = (value) =>
    typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype ?
        value as Record<string, unknown> : fail("an object");

/** Any value at all, for data that is only stored or passed back. */
export const anything: Check<unknown> = (value) => value;

/** A document position. */
export const position: Check<{ row: number; column: number }> = (value) => {
    const { row, column } = record(value);
    return { row: index(row), column: index(column) };
};

/** A document range. */
export const range: Check<{ start: { row: number; column: number }; end: { row: number; column: number } }> = (value) => {
    const { start, end } = record(value);
    return { start: position(start), end: position(end) };
};

/** A value that can be written as JSON, of limited size and depth: for settings. */
export const setting: Check<unknown> = (value) => {
    let left = 10_000;
    function visit(item: unknown, depth: number): void {
        left -= typeof item === "string" ? item.length + 1 : 1;
        if (left < 0 || depth > 10) {
            fail("a smaller value");
        }
        if (item === null || ["string", "boolean"].includes(typeof item) || Number.isFinite(item)) {
            return;
        }
        if (Array.isArray(item)) {
            item.forEach((child) => visit(child, depth + 1));
            return;
        }
        for (const [key, child] of Object.entries(record(item))) {
            if (key === "__proto__") {
                fail("another name than __proto__");
            }
            left -= key.length;
            visit(child, depth + 1);
        }
    }
    visit(value, 0);
    return value;
};

/** Checks for each argument of a call. */
export type Checks<A extends unknown[]> = { [K in keyof A]: Check<A[K]> };

/** Applies the checks to what was sent. Missing arguments are `undefined`; extra ones are dropped. */
export function checkArguments<A extends unknown[]>(checks: Checks<A>, sent: unknown): A {
    if (!Array.isArray(sent)) {
        throw new BadArgument("expected a list of arguments");
    }
    return checks.map((check, position) => {
        try {
            return (check as Check<unknown>)(sent[position]);
        } catch (error) {
            throw new BadArgument(`argument ${position + 1}: ${(error as Error).message}`);
        }
    }) as A;
}
