import { describe, expect, it } from "vitest";
import { hasOneLineBreak, lineBreak, textEdits, wellFormed, type TextEdit } from "../app/js/session/text_change.ts";

const apply = (text: string, edits: TextEdit[]) =>
    edits.reduceRight((now, { at, remove, insert }) => now.slice(0, at) + insert + now.slice(at + remove), text);

/** Numbers that are the same on each run */
export function random(seed: number) {
    return (below: number) => {
        seed = seed + 0x6d2b79f5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) % below;
    };
}

describe("the change of a text", () => {
    it.each<[string, string, string, TextEdit[]]>([
        ["nothing", "abc", "abc", []],
        ["a letter", "one\ntwo\n", "one\ntwos\n", [{ at: 7, remove: 0, insert: "s" }]],
        ["two places", "a1\nb\nc\nd1\n", "a2\nb\nc\nd2\n", [{ at: 1, remove: 1, insert: "2" }, { at: 8, remove: 1, insert: "2" }]],
        ["half of an emoji is the same", "x🙂y", "x🙃y", [{ at: 1, remove: 2, insert: "🙃" }]],
        ["the other half is the same", "\u{1f642}", "\u{1fa42}", [{ at: 0, remove: 2, insert: "\u{1fa42}" }]],
        ["a line in CRLF", "a\r\nb", "a\r\n\r\nb", [{ at: 3, remove: 0, insert: "\r\n" }]],
        ["a line break of another kind", "a\r\nb", "a\nb", [{ at: 1, remove: 2, insert: "\n" }]],
        ["from nothing", "", "a", [{ at: 0, remove: 0, insert: "a" }]],
        ["to nothing", "a\n", "", [{ at: 0, remove: 2, insert: "" }]]
    ])("%s", (_name, before, after, edits) => {
        expect(textEdits(before, after)).toEqual(edits);
        expect(apply(before, edits)).toBe(after);
    });

    it("gives the new text, whatever changed, and never cuts a character or CRLF", () => {
        const dice = random(1);
        const pieces = ["a", "b", "\n", "\r\n", "🙂", "🙃", "\u{1fa42}", "é", "\r", "line\n"];
        const make = () => Array.from({ length: dice(30) }, () => pieces[dice(pieces.length)]).join("");
        for (let i = 0; i < 5000; i++) {
            const before = make();
            const cut = dice(before.length + 1);
            const after = wellFormed(dice(2) ? make() : before.slice(0, cut) + make() + before.slice(cut + dice(5)));
            const start = wellFormed(before);
            const edits = textEdits(start, after);
            expect(apply(start, edits)).toBe(after);
            for (const { at, remove, insert } of edits) {
                expect(wellFormed(insert)).toBe(insert);
                for (const place of [at, at + remove]) {
                    expect(start.slice(place - 1, place + 1)).not.toBe("\r\n");
                    expect(start.charCodeAt(place) >= 0xdc00 && start.charCodeAt(place) < 0xe000).toBe(false);
                }
            }
        }
    });

    it("copes with a file that is new from top to bottom", () => {
        const before = Array.from({ length: 20_000 }, (_, i) => `old ${i}\n`).join("");
        const after = Array.from({ length: 20_000 }, (_, i) => `new ${i}\n`).join("");
        const start = performance.now();
        expect(apply(before, textEdits(before, after))).toBe(after);
        expect(performance.now() - start).toBeLessThan(2000);
    });
});

it("knows line breaks", () => {
    expect([lineBreak("a"), lineBreak("a\r\nb\n"), lineBreak("a\nb\r\n"), lineBreak("a\rb")]).toEqual([null, "\r\n", "\n", "\r"]);
    expect([hasOneLineBreak("a\r\nb\r\n"), hasOneLineBreak("a\r\nb\n"), hasOneLineBreak("a")]).toEqual([true, false, true]);
});
