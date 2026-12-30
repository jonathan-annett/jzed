/** The line based three-way merge */
import { expect, test } from "vitest";
import { applyLines, diffLines, mergeLines, splitLines } from "../app/js/fs/merge.ts";

function merged(base: string, mine: string, theirs: string): string {
    const change = mergeLines(base, mine, theirs);
    return change === "conflict" ? "conflict" : applyLines(splitLines(mine), change).join("\n");
}

test("diffLines finds one block, and applying it gives the other side", () => {
    const texts = ["", "a", "a\nb", "b\na", "a\nb\nc", "a\nx\ny\nc", "a\na\na", "a\n"];
    for (const a of texts) {
        for (const b of texts) {
            expect(applyLines(splitLines(a), diffLines(splitLines(a), splitLines(b))), a + " " + b).toEqual(splitLines(b));
        }
    }
});

test("changes of separate lines are combined, from either side", () => {
    const base = "1\n2\n3\n4\n5";
    expect(merged(base, "1\n2\n3\n4\n5 mine", "0\n1\n2\n3\n4\n5")).toBe("0\n1\n2\n3\n4\n5 mine");
    expect(merged(base, "1 mine\n2\n3\n4\n5", "1\n2\n3\n5")).toBe("1 mine\n2\n3\n5");
    expect(merged(base, "1\nmine\n2\n3\n4\n5", "1\n2\n3\nfour\n5")).toBe("1\nmine\n2\n3\nfour\n5");
});

test("changes that touch are not combined", () => {
    const base = "1\n2\n3";
    for (const [mine, theirs] of [
        ["1\nmine\n3", "1\ntheirs\n3"],
        // Neighbouring lines
        ["1 mine\n2\n3", "1\n2 theirs\n3"],
        // Insertions at the same place
        ["mine\n1\n2\n3", "theirs\n1\n2\n3"]
    ]) {
        expect(merged(base, mine!, theirs!)).toBe("conflict");
    }
});

test("nothing is changed when there is nothing to add", () => {
    expect(mergeLines("a", "b", "a")).toBeNull();
    expect(mergeLines("a", "b", "b")).toBeNull();
});

test("a change of the kind of line break is not merged away", () => {
    expect(mergeLines("a\nb\nc", "a\nb\nmine", "a\r\nb\r\nc")).toBe("conflict");
});
