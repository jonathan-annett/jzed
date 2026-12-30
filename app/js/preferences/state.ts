/** What the dialog says about a preference: its value and where that comes from. No page, no services. */
import {
    expectation, expressionProblem, isValid, mergePatterns, type Preference, type ThemeNames
} from "./schema.ts";

/** The values of one preference in the places that can set it; see `ConfigService.getPreferenceSources`. */
export interface PreferenceSources {
    /** In `/user.json`, as it stands there. `undefined` if it does not. */
    readonly user: unknown;
    /** From the open project's `/zedconfig.json`, if it may set it and does. */
    readonly project: unknown;
    /** What the editor uses. */
    readonly effective: unknown;
}

export interface PreferenceState {
    /** What the editor uses. */
    readonly value: unknown;
    /** What it would use without the project: what the user changes. */
    readonly own: unknown;
    /** Whether `/user.json` has it, so that it can be reset. */
    readonly stored: boolean;
    /** Whether the user's own value differs from the default. */
    readonly changed: boolean;
    /** Whether the value in `/user.json` cannot be used. */
    readonly invalid: boolean;
    /** Who set `value`. "other": an extension, or a file that `/user.json` imports. */
    readonly from: "default" | "user" | "project" | "other";
}

/** Equality of preference values. */
export function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

export function stateOf(preference: Preference, sources: PreferenceSources, themes: ThemeNames): PreferenceState {
    const stored = sources.user !== undefined;
    const valid = stored && isValid(preference, sources.user, themes);
    let own: unknown = preference.default;
    if (valid) {
        own = preference.type === "patterns" ?
            mergePatterns(sources.user as string[], preference.default) : sources.user;
    } else if (!stored && sources.project === undefined && !preference.risk && sources.effective !== undefined) {
        own = sources.effective;
    }
    const fromProject = sources.project !== undefined;
    return {
        value: fromProject ? sources.effective : own,
        own,
        stored,
        changed: valid && !same(own, preference.default),
        invalid: stored && !valid,
        from: fromProject ? "project" : valid ? "user" : same(own, preference.default) ? "default" : "other"
    };
}

/** A value in words. `themes` gives the display names of themes. */
export function valueText(preference: Preference, value: unknown, themes: Readonly<Record<string, string>> = {}): string {
    switch (preference.type) {
        case "boolean":
            return value === true ? "on" : "off";
        case "integer":
            return value === null ? preference.none ?? "" : `${String(value)}${preference.unit ? " " + preference.unit : ""}`;
        case "choice": {
            const names = typeof preference.options === "string" ? themes : preference.options as Record<string, string>;
            return Object.hasOwn(names, String(value)) ? names[String(value)]! : String(value);
        }
        case "patterns":
            return Array.isArray(value) ? value.join(" | ") || "none" : "";
        case "text":
            return String(value);
    }
}

/** What there is to say about where the value comes from. `show` puts values in words. */
export function notesOn(preference: Preference, state: PreferenceState, stored: unknown, show: (value: unknown) => string): string[] {
    const notes: string[] = [];
    if (state.invalid) {
        const written = JSON.stringify(stored) ?? "";
        notes.push(`Not valid: /user.json has ${written.length > 60 ? written.slice(0, 60) + "..." : written}. ` +
            `It must be ${expectation(preference)}. The default is used instead.`);
    }
    if (state.from === "project") {
        notes.push(preference.type === "patterns" ?
            "This project adds to the list. Here you change your own part of it." :
            `Set by this project. Here you change your own setting (${show(state.own)}), but this project still overrides it.`);
    }
    if (state.from === "other") {
        notes.push("Set by an extension or a file that your configuration imports.");
    }
    if (state.changed) {
        notes.push("Default: " + show(preference.default));
    }
    if (preference.unused) {
        notes.push("Has no effect: " + preference.unused);
    }
    return notes;
}

/** The value that was typed for a preference, or what is wrong with it. `undefined`: take the setting out. */
export function parseTyped(preference: Preference, typed: string): { readonly value: unknown } | { readonly problem: string } {
    const words = typed.trim();
    let value: unknown = words;
    if (preference.type === "integer") {
        value = words === "" ? null : /^-?\d{1,15}$/.test(words) ? Number(words) : words;
    } else if (preference.type === "text" && preference.regularExpression) {
        if (words === "") {
            return { value: undefined };
        }
        const wrong = words.length <= preference.maxLength ? expressionProblem(words) : null;
        if (wrong) {
            return { problem: `This is not a regular expression that can be used (${wrong}). Nothing was changed.` };
        }
    } else if (preference.type === "patterns") {
        value = words.split("|").map((part) => part.trim()).filter(Boolean);
        if ((value as string[]).some((part) => part.startsWith("!"))) {
            return { problem: "Leave out what should not be hidden, instead of writing ! in front of it." };
        }
    }
    return isValid(preference, value) ? { value } : { problem: `It must be ${expectation(preference)}.` };
}
