import { describe, expect, it } from "vitest";
import { method } from "../app/js/sandbox/api.ts";
import { SHIPPED } from "../app/js/sandbox/principal.ts";
import {
    checkArguments, flag, index, list, number, optional, path, position, range, record, sessionPath, setting, text, type Check
} from "../app/js/sandbox/validate.ts";

const rejects = (check: Check<unknown>, values: unknown[]) => {
    for (const value of values) {
        expect(() => check(value), String(JSON.stringify(value))).toThrow(/expected|smaller/);
    }
};

describe("argument checks", () => {
    it("take the described type only", () => {
        rejects(text(3), [1, null, undefined, {}, ["a"], "abcd", new String("a")]);
        rejects(path, ["", 1, null, "/a\0b", "x".repeat(5000), ["/a"]]);
        rejects(sessionPath, [1, {}, ["/a"], true]);
        rejects(index, [-1, NaN, Infinity, "1", null, {}]);
        rejects(number(1, 2), [0, 3, "1", undefined]);
        rejects(list(index), ["ab", { length: 1 }, [1, "a"], null]);
        rejects(record, [null, [], "a", new Map(), new Date()]);
        rejects(position, [null, { row: 0 }, { row: "0", column: 0 }, [0, 0]]);
        rejects(range, [{ start: { row: 0, column: 0 } }, 1]);
        expect(sessionPath(null)).toBeUndefined();
        expect(optional(index)(null)).toBeUndefined();
        expect(flag("x")).toBe(true);
        expect(position({ row: 1, column: 2, extra: 1 })).toEqual({ row: 1, column: 2 });
    });
    it("limit settings to small plain data", () => {
        rejects(setting, [undefined, NaN, new Date(), "x".repeat(20_000), JSON.parse('{"__proto__": 1}'),
            JSON.parse("[".repeat(20) + "]".repeat(20)), Array(20_000).fill(1)]);
        for (const value of [null, true, 1, "a", ["a"], { a: { b: [1] } }]) {
            expect(setting(value)).toEqual(value);
        }
    });
    it("apply to each argument, and drop extra ones", () => {
        expect(checkArguments([text(), optional(index)], ["a", undefined, "extra"])).toEqual(["a", undefined]);
        expect(() => checkArguments([text()], undefined)).toThrow("list of arguments");
        expect(() => checkArguments([text()], { 0: "a", length: 1 })).toThrow("list of arguments");
        expect(() => checkArguments([text(), index], ["a", "b"])).toThrow("argument 2");
    });
    it("run before the method", () => {
        let ran = false;
        const probe = method<[number]>([index], () => {
            ran = true;
        });
        expect(() => probe.call(SHIPPED, ["a"])).toThrow();
        expect(ran).toBe(false);
        probe.call(SHIPPED, [1]);
        expect(ran).toBe(true);
    });
});
