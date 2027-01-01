/** The text behind a field that shows dots only (tests/github_private.spec.ts has the field itself, in a browser) */
import { describe, expect, it } from "vitest";
import { composedFrom, DOT, followField, insertInto } from "../app/js/zip/dotted_field.ts";

const dots = (count: number) => DOT.repeat(count);

describe("text that is typed, pasted or dropped", () => {
    it("goes in at the caret, or in place of what is selected, and the caret is after it", () => {
        expect(insertInto("", 0, 0, "a")).toEqual({ text: "a", caret: 1 });
        expect(insertInto("abc", 3, 3, "d")).toEqual({ text: "abcd", caret: 4 });
        expect(insertInto("abc", 1, 1, "XY")).toEqual({ text: "aXYbc", caret: 3 });
        expect(insertInto("abc", 1, 2, "XY")).toEqual({ text: "aXYc", caret: 3 });
        expect(insertInto("abc", 0, 3, "X")).toEqual({ text: "X", caret: 1 });
    });

    it("is one line: line breaks at its end go, others become spaces", () => {
        expect(insertInto("ab", 1, 1, "X\r\n")).toEqual({ text: "aXb", caret: 2 });
        expect(insertInto("", 0, 0, "X\r\nY\nZ\n\n")).toEqual({ text: "X Y Z", caret: 5 });
        expect(insertInto("ab", 1, 1, "\n")).toEqual({ text: "ab", caret: 1 });
    });
});

describe("a change that the browser made by itself", () => {
    it("took away the characters whose dots are gone", () => {
        // Backspace at the end, in the middle, and Delete at the start
        expect(followField("abcd", dots(3), 3)).toEqual({ text: "abc", caret: 3 });
        expect(followField("abcd", dots(3), 1)).toEqual({ text: "acd", caret: 1 });
        expect(followField("abcd", dots(3), 0)).toEqual({ text: "bcd", caret: 0 });
        // A selection in the middle, and everything
        expect(followField("abcd", dots(2), 1)).toEqual({ text: "ad", caret: 1 });
        expect(followField("abcd", "", 0)).toEqual({ text: "", caret: 0 });
    });

    it("changes nothing if the field is as it was", () => {
        expect(followField("abcd", dots(4), 2)).toEqual({ text: "abcd", caret: 2 });
        expect(followField("", "", 0)).toEqual({ text: "", caret: 0 });
    });

    it("put in what is no dot, between the dots that were there", () => {
        expect(followField("abcd", `${dots(2)}X${dots(2)}`, 3)).toEqual({ text: "abXcd", caret: 3 });
        expect(followField("abcd", `${dots(1)}XYZ${dots(1)}`, 4)).toEqual({ text: "aXYZd", caret: 4 });
        expect(followField("abcd", "filled in", 9)).toEqual({ text: "filled in", caret: 9 });
        // The caret is not always behind it
        expect(followField("abcd", `${dots(2)}XY${dots(2)}`, 2)).toEqual({ text: "abXYcd", caret: 2 });
    });
});

describe("what an input method sends while it composes", () => {
    /** Each text of `sent` put where it belongs, as the field does it */
    const compose = (...sent: string[]) => {
        let text = "";
        let before: { start: number; text: string } | null = null;
        for (const data of sent) {
            const start = composedFrom(before, text.length, data);
            text = text.slice(0, start) + data;
            before = { start, text: data };
        }
        return text;
    };

    it("takes the place of what it sent before, if it sends all of it again", () => {
        expect(compose("a", "ab", "abc")).toBe("abc");
        expect(compose("a", "ab", "abc", "ab")).toBe("ab");
    });

    it("is added, if it sends only what is new", () => {
        expect(compose("a", "b", "c")).toBe("abc");
        expect(compose("a", "a", "b")).toBe("aab");
    });

    it("ends with the same text, which is not typed twice", () => {
        expect(composedFrom({ start: 2, text: "ab" }, 4, "ab", true)).toBe(2);
        expect(composedFrom({ start: 2, text: "ab" }, 4, "abc", true)).toBe(2);
        expect(composedFrom({ start: 2, text: "ab" }, 4, "x", true)).toBe(4);
    });

    it("goes in at the caret if nothing was sent before, or the caret was moved since", () => {
        expect(composedFrom(null, 3, "a")).toBe(3);
        expect(composedFrom({ start: 2, text: "ab" }, 3, "abc")).toBe(3);
    });
});
