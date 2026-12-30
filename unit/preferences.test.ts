import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { filterUntrusted, NEVER_FROM_PROJECT, UNTRUSTED_PREFERENCES } from "../app/js/lib/project_trust.js";
import {
    clamp, GROUPS, isUsable, isValid, mergePatterns, ownPatterns, PREFERENCE_NAMES, PREFERENCES, preferenceNamed, USER_ONLY,
    withDefaultsForInvalid, type Preference
} from "../app/js/preferences/schema.ts";
import { notesOn, parseTyped, stateOf, valueText } from "../app/js/preferences/state.ts";
import { cleanAddedConfig } from "../app/js/sandbox/package_config.ts";
import { preferenceRefusal } from "../app/js/sandbox/policy.ts";
import { matching } from "../app/js/lib/searchable_list.ts";

const root = path.resolve(import.meta.dirname, "..");
const readJson = (file: string) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const defaults: Record<string, unknown> = readJson("app/config/default/preferences.json").preferences;
const all = PREFERENCE_NAMES.map((name) => [name, PREFERENCES[name] as Preference] as const);

function filesUnder(folder: string, ending: RegExp): string[] {
    return readdirSync(folder).flatMap((name) => {
        const file = path.join(folder, name);
        return statSync(file).isDirectory() ? filesUnder(file, ending) : ending.test(name) ? [file] : [];
    });
}

describe("the schema and the shipped files", () => {
    it("agree on names and defaults", () => {
        const listed = Object.fromEntries(all.filter(([, preference]) => !preference.notInDefaults)
            .map(([name, preference]) => [name, preference.default]));
        expect(listed).toEqual(defaults);
    });
    it("agree on themes", () => {
        expect(readJson("app/config/default/editor_themes.json").editor_themes).toHaveProperty(PREFERENCES.editorTheme.default);
        expect(readJson("app/config/default/window_themes.json").window_themes).toHaveProperty(PREFERENCES.windowTheme.default);
    });
    it("cover every preference that code and commands name", () => {
        const used = new Set<string>();
        for (const file of [...filesUnder(path.join(root, "app/js"), /\.(js|ts)$/), ...filesUnder(path.join(root, "app/config"), /\.(js|json)$/)]) {
            const source = readFileSync(file, "utf8");
            for (const [, name] of source.matchAll(/(?:(?:[gs]et|getUser|toggle|reset)Preference\(\s*|incrementInteger\(\s*|"preference": )"(\w+)"/g)) {
                used.add(name!);
            }
            for (const [, name] of source.matchAll(/\binputs\.preferences\.(\w+)/g)) {
                used.add(name!);
            }
        }
        expect(used.size).toBeGreaterThan(30);
        expect([...used].filter((name) => !preferenceNamed(name))).toEqual([]);
    });
    it("have valid defaults, labels and known groups", () => {
        for (const [name, preference] of all) {
            expect(isValid(preference, preference.default), name).toBe(true);
            expect(preference.label.length, name).toBeLessThanOrEqual(45);
            expect(preference.description, name).toMatch(/^[A-Z].*\.$/);
            expect(GROUPS).toContain(preference.group);
            expect(preference.unused !== undefined, name).toBe(preference.group === "No effect at present");
        }
        expect(new Set(all.map(([, preference]) => preference.label)).size).toBe(all.length);
    });
});

describe("who may set a preference", () => {
    // Written out: a slip in the schema must not widen the rules unnoticed
    it("is decided by the trust rule of phase 3a", () => {
        expect(Object.keys(UNTRUSTED_PREFERENCES).sort()).toEqual([
            "detectIndentation", "displayIndentGuides", "gotoExclude", "highlightActiveLine", "highlightGutterLine",
            "highlightSelectedWord", "printMarginColumn", "scrollPastEnd", "showFoldWidgets", "showGutter", "showInvisibles",
            "showPrintMargin", "tabSize", "useSoftTabs", "wordWrap", "wordWrapColumn"
        ]);
        expect([...NEVER_FROM_PROJECT].sort()).toEqual(["allowRemoteScripts", "autoUpdatePackages", "hostHiddenFiles", "hostSessions", "joinSessions", "zedremServer"]);
        expect(NEVER_FROM_PROJECT).toEqual(USER_ONLY);
    });
    it("agrees with the flags for each of them", () => {
        for (const [name, preference] of all) {
            const { preferences } = filterUntrusted({ preferences: { [name]: preference.default } });
            expect(Object.hasOwn(preferences, name), name).toBe(preference.untrustedProject === true);
            expect(preferenceRefusal(name) === null, name).toBe(preference.risk === undefined);
            const added = cleanAddedConfig({ preferences: { [name]: preference.default } }, { kind: "package", id: "gh/a/b" },
                () => ({ core: false, userOnly: false }));
            expect(Object.hasOwn(added.config.preferences as object, name), name).toBe(preference.risk === undefined);
            expect(!(preference.risk && preference.untrustedProject), name).toBe(true);
        }
    });
    it("bounds the values of an untrusted project", () => {
        const check = (name: string, value: unknown) => filterUntrusted({ preferences: { [name]: value } }).ignored.length === 0;
        expect([check("tabSize", 1), check("tabSize", 16), check("tabSize", 0), check("tabSize", 17), check("tabSize", "4"), check("tabSize", 2.5)])
            .toEqual([true, true, false, false, false, false]);
        expect([check("wordWrapColumn", null), check("wordWrapColumn", 20), check("wordWrapColumn", 19), check("tabSize", null)])
            .toEqual([true, true, false, false]);
        expect([check("printMarginColumn", 1000), check("printMarginColumn", 1001), check("wordWrap", 1)]).toEqual([true, false, false]);
        expect([check("gotoExclude", ["a*b*c*"]), check("gotoExclude", ["*a*b*c*"]), check("gotoExclude", Array(21).fill("a")),
            check("gotoExclude", ["x".repeat(101)]), check("gotoExclude", [""]), check("gotoExclude", "a")])
            .toEqual([true, false, false, false, false, false]);
    });
    it("refuses extensions a value that cannot be used", () => {
        expect(preferenceRefusal("tabSize", 2)).toBeNull();
        expect(preferenceRefusal("tabSize", "2")).toMatch(/whole number from 1 to 16/);
        expect(preferenceRefusal("theirOwn", { any: "thing" })).toBeNull();
        const { config, dropped } = cleanAddedConfig({
            preferences: { tabSize: 99, wordWrap: true, own: 1 }, modes: { m: { preferences: { fontSize: "x", tabSize: 2 } } }
        }, { kind: "package", id: "gh/a/b" }, () => ({ core: false, userOnly: false }));
        expect(config.preferences).toEqual({ wordWrap: true, own: 1 });
        expect((config.modes as any).m.preferences).toEqual({ tabSize: 2 });
        expect(dropped).toEqual(["preferences.tabSize", "modes.m.preferences.fontSize"]);
    });
});

describe("values", () => {
    const themes = { editorThemes: ["zed_dark"], windowThemes: ["zed_dark"] };
    it("are checked by type and range", () => {
        for (const [name, good, bad] of [
            ["wordWrap", [true, false], ["true", 1, null]],
            ["fontSize", [6, 72], [5, 73, 12.5, "12", NaN, Infinity, null]],
            ["saveTimeout", [0, -1], [-2]],
            ["keybinding", ["vim"], ["Vim", "toString", "", 1]],
            ["fontFamily", ["monospace"], ["", " ", "a\nb", "x".repeat(501), 1]],
            ["gotoExclude", [[], ["!*/.git/*", "a"]], [[""], ["!"], ["!!a"], [1], "a", { 0: "a", length: 1 }]]
        ] as const) {
            for (const value of good) {
                expect(isUsable(name, value), `${name} ${value}`).toBe(true);
            }
            for (const value of bad) {
                expect(isUsable(name, value), `${name} ${value}`).toBe(false);
            }
        }
        expect(isUsable("editorTheme", "gone", themes)).toBe(false);
        expect(isUsable("editorTheme", "gone")).toBe(true);
        expect(isUsable("unknown", {})).toBe(true);
        expect(isUsable("__proto__", {})).toBe(true);
    });
    it("give way to the default when they are not valid", () => {
        const given = { tabSize: 99, wordWrap: true, own: "x" };
        expect(withDefaultsForInvalid(given)).toEqual({ tabSize: 4, wordWrap: true, own: "x" });
        expect(given.tabSize).toBe(99);
    });
    it("stay in range when a command counts up or down", () => {
        expect([clamp("tabSize", 0), clamp("tabSize", 17), clamp("tabSize", 3), clamp("own", -5)]).toEqual([1, 16, 3, -5]);
    });
    it("can be typed", () => {
        expect(parseTyped(PREFERENCES.tabSize, " 8 ")).toEqual({ value: 8 });
        for (const typed of ["", "0", "17", "4.5", "1e1", "four", "0x4"]) {
            expect(parseTyped(PREFERENCES.tabSize, typed), typed).toHaveProperty("problem");
        }
        expect(parseTyped(PREFERENCES.wordWrapColumn, "")).toEqual({ value: null });
        expect(parseTyped(PREFERENCES.gotoExclude, "a | */b/* |")).toEqual({ value: ["a", "*/b/*"] });
        expect(parseTyped(PREFERENCES.gotoExclude, "!a")).toHaveProperty("problem");
    });
    it("of a list are saved as the difference from the default", () => {
        const base = PREFERENCES.gotoExclude.default;
        for (const wanted of [[...base], ["x", ...base], ["x"], [], [base[1]!, "y"]]) {
            const own = ownPatterns(wanted, base);
            expect(mergePatterns(own, base).sort()).toEqual([...wanted].sort());
        }
        expect(ownPatterns(base, base)).toEqual([]);
        expect(ownPatterns(["x"], ["a"])).toEqual(["x", "!a"]);
    });
});

describe("where a value comes from", () => {
    const themes = { editorThemes: ["zed_dark"], windowThemes: ["zed_dark"] };
    const at = (user: unknown, project: unknown, effective: unknown) =>
        stateOf(PREFERENCES.tabSize, { user, project, effective }, themes);
    const notes = (user: unknown, project: unknown, effective: unknown) =>
        notesOn(PREFERENCES.tabSize, at(user, project, effective), user, (value) => valueText(PREFERENCES.tabSize, value)).join(" ");

    it("is told apart", () => {
        expect(at(undefined, undefined, 4)).toMatchObject({ value: 4, from: "default", stored: false, changed: false, invalid: false });
        expect(at(2, undefined, 2)).toMatchObject({ value: 2, from: "user", stored: true, changed: true });
        expect(at(4, undefined, 4)).toMatchObject({ from: "user", stored: true, changed: false });
        expect(at(3, 2, 2)).toMatchObject({ value: 2, own: 3, from: "project", changed: true });
        expect(at(undefined, undefined, 8)).toMatchObject({ value: 8, from: "other", stored: false });
        expect(at("x", undefined, 4)).toMatchObject({ value: 4, own: 4, invalid: true, stored: true, changed: false });
        // An imported file cannot switch these on
        expect(stateOf(PREFERENCES.allowRemoteScripts, { user: undefined, project: undefined, effective: true }, themes).value).toBe(false);
    });
    it("is explained", () => {
        expect(notes(undefined, undefined, 4)).toBe("");
        expect(notes(3, 2, 2)).toMatch(/Set by this project.*\(3 columns\).*still overrides/);
        expect(notes(99, undefined, 4)).toMatch(/has 99\. It must be a whole number from 1 to 16\. The default/);
        expect(notes(undefined, undefined, 8)).toMatch(/extension/);
    });
});

it("the list finds rows that contain every word", () => {
    const rows = [{ search: "Word wrap wordWrap" }, { search: "Wrap the selection" }];
    expect(matching(rows, "wrap WORD")).toEqual([rows[0]]);
    expect(matching(rows, "")).toEqual(rows);
    expect(matching(rows, "wrap x")).toEqual([]);
});
