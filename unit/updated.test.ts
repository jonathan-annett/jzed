/** Which failures count as "jZed has been updated" */
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeError } from "../app/js/lib/notices.js";
import { isUpdated, UPDATED } from "../app/js/lib/updated.ts";

const FILE = "https://jzed.example/assets/convert_dialog-C6uajHj9.js";
const CHROME = "Failed to fetch dynamically imported module: " + FILE;

afterEach(() => vi.unstubAllGlobals());

describe("a part of the editor that is not there any more", () => {
    it.each([
        ["Chrome", CHROME],
        ["Firefox", "error loading dynamically imported module: " + FILE],
        ["Safari", "Importing a module script failed."]
    ])("is recognised in %s, and described in plain words", (_browser, message) => {
        expect(isUpdated(new TypeError(message))).toBe(true);
        expect(describeError(new TypeError(message))).toBe("jZed has been updated. Load the page again.");
    });

    it.each([
        new TypeError("Failed to fetch"),
        new TypeError("x is not a function"),
        new TypeError("Cannot read a file: " + CHROME),
        new TypeError("Failed to resolve module specifier 'x'"),
        new SyntaxError("The requested module './a.js' does not provide an export named 'b'"),
        // Not from the browser
        new Error(CHROME),
        { name: "TypeError", message: CHROME },
        CHROME, 404, null, undefined
    ])("is not any other error: %s", (error) => {
        expect(isUpdated(error)).toBe(false);
        expect(describeError(error)).not.toContain(UPDATED);
    });

    it("is not what fails without a network, where loading the page again would lose it", () => {
        vi.stubGlobal("navigator", { onLine: false });
        expect(isUpdated(new TypeError(CHROME))).toBe(false);
        vi.stubGlobal("navigator", { onLine: true });
        expect(isUpdated(new TypeError(CHROME))).toBe(true);
    });
});
