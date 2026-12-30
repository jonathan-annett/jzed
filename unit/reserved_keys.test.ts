import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    alternatives, isReserved, normalizeCombo, OBSERVED_TO_ARRIVE, platformOf, RESERVED, shownBinding, type Binding, type Platform
} from "../app/js/lib/reserved_keys.ts";

const PLATFORMS: Platform[] = ["mac", "windows", "chromeos"];
// keys.json is JSON5 in name only
const keys = JSON.parse(readFileSync(new URL("../app/config/default/keys.json", import.meta.url), "utf8")).keys as
    Record<string, Binding>;

describe("normalizeCombo", () => {
    it("reads every spelling of keys.json", () => {
        expect(normalizeCombo("Command+Ctrl+F")).toBe("ctrl meta f");
        expect(normalizeCombo("Ctrl-Command-F")).toBe("ctrl meta f");
        expect(normalizeCombo("Ctrl-+")).toBe("ctrl +");
        expect(normalizeCombo("Ctrl--")).toBe("ctrl -");
        expect(normalizeCombo("Command--")).toBe("meta -");
        expect(normalizeCombo("Option-Shift-Left")).toBe("alt shift left");
        expect(normalizeCombo("F5")).toBe("f5");
        expect(normalizeCombo("Ctrl-Shift-]")).toBe("ctrl shift ]");
        expect(normalizeCombo("ctrl-pgdown")).toBe("ctrl pagedown");
    });
    it("splits alternatives", () => {
        expect(alternatives("Alt-T|Ctrl-T", "windows")).toEqual(["Alt-T", "Ctrl-T"]);
        expect(alternatives({ mac: "Command-T" }, "windows")).toEqual([]);
        expect(alternatives("Ctrl-|", "windows")).toEqual(["Ctrl-|"]);
    });
});

describe("what a menu shows", () => {
    it("is the first binding that reaches the page", () => {
        expect(shownBinding({ mac: "Alt-T|Command-T", win: "Alt-T|Ctrl-T" }, "windows")).toBe("Alt-T");
        expect(shownBinding("Ctrl-T|Alt-T", "windows")).toBe("Alt-T");
        expect(shownBinding({ mac: "Command-Shift-]|Ctrl-Alt-L", win: "Ctrl-Shift-]|Ctrl-Alt-L" }, "mac")).toBe("Ctrl-Alt-L");
        expect(shownBinding({ mac: "Command-Shift-]|Ctrl-Alt-L", win: "Ctrl-Shift-]|Ctrl-Alt-L" }, "windows")).toBe("Ctrl-Shift-]");
    });
    it("is nothing when all are reserved", () => {
        expect(shownBinding({ mac: "Command-N", win: "Ctrl-N" }, "windows")).toBeUndefined();
        expect(shownBinding("Ctrl-PageUp", "mac")).toBeUndefined();
        expect(shownBinding(undefined, "mac")).toBeUndefined();
    });
    it("depends on the platform", () => {
        // Control on a Mac is not the browser's modifier
        expect(shownBinding("Ctrl-N", "mac")).toBe("Ctrl-N");
        expect(shownBinding("Ctrl-Shift-Q", "windows")).toBe("Ctrl-Shift-Q");
        expect(shownBinding("Ctrl-Shift-Q", "chromeos")).toBeUndefined();
    });
    it("leaves alone what the page can take over", () => {
        for (const combo of ["Ctrl-S", "Ctrl-P", "Ctrl-F", "Ctrl-L", "Ctrl-1", "Ctrl-D", "Ctrl-R", "F1", "F5", "F10", "F11"]) {
            expect(isReserved(combo, "windows"), combo).toBe(false);
        }
    });

    it("leaves these commands of keys.json without a key to show", () => {
        const none = (platform: Platform) => Object.entries(keys)
            .filter(([, binding]) => alternatives(binding, platform).length && !shownBinding(binding, platform))
            .map(([name]) => name).sort();
        const everywhere = ["Cursor:Paragraph Down", "Cursor:Paragraph Up", "File:New", "Window:Close", "Window:New"];
        expect(none("windows")).toEqual(everywhere);
        expect(none("chromeos")).toEqual(everywhere);
        expect(none("mac")).toEqual([...everywhere, "Zed:Quit"].sort());
    });
});

it("agrees with what was seen on a Mac", () => {
    expect(RESERVED.filter((entry) => entry.observed).map((entry) => entry.keys).sort()).toEqual(["Command-N", "Command-T", "Command-W"]);
    for (const combo of OBSERVED_TO_ARRIVE) {
        expect(isReserved(combo, "mac"), combo).toBe(false);
    }
    // The file tree's key: the one that arrives is the one shown
    expect(shownBinding(keys["Navigate:File Tree"], "mac")).toBe("Alt-T");
});

it("names the platform", () => {
    expect(platformOf({ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; CrOS x86_64 1)" })).toBe("chromeos");
    expect(platformOf({ platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" })).toBe("mac");
    expect(platformOf({ platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" })).toBe("windows");
});

it("says for every entry who takes the key and how sure that is", () => {
    for (const entry of RESERVED) {
        expect(entry.platforms.length).toBeGreaterThan(0);
        expect(entry.does).not.toBe("");
        for (const platform of PLATFORMS.filter((p) => entry.platforms.includes(p))) {
            expect(isReserved(entry.keys, platform)).toBe(true);
        }
    }
});
