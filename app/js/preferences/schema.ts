/**
 * Every preference of the editor: its type, default, meaning and who may set
 * it. THIS IS THE ONE PLACE to describe a preference. Derived from it are:
 *
 * - the preferences dialog (`dialog.ts`);
 * - what an untrusted project may set (`lib/project_trust.js`);
 * - what no project and no extension may set (the same file, and
 *   `sandbox/policy.ts`);
 * - which values in the configuration files count (`config.js`): instead of a
 *   value that fails its check, the default is used;
 * - the type `KnownPreferences` (`types/config.ts`).
 *
 * The defaults in `config/default/preferences.json` are what the editor loads.
 * They are repeated here because the dialog has to know them even when that
 * file is replaced; `unit/preferences.test.ts` checks that the two agree.
 *
 * Nothing here touches the page or a service.
 */

/** Headings of the dialog, in its order. */
export const GROUPS = [
    "Editing", "Appearance", "Files and projects", "Code completion", "Security", "No effect at present"
] as const;

export type Group = typeof GROUPS[number];

interface Common<T> {
    /** Short plain-English name. */
    readonly label: string;
    /** One line that says what it does. */
    readonly description: string;
    readonly group: Group;
    readonly default: T;
    /**
     * A project that the user has not trusted may set it, if the value passes
     * the check (and `untrustedCheck`). Such a value overrides the user's own.
     */
    readonly untrustedProject?: true;
    /** A stricter check for values from an untrusted project. */
    readonly untrustedCheck?: (value: unknown) => boolean;
    /**
     * Security-relevant: only the user sets it, never a project (trusted or
     * not) nor an extension. The text tells the user what changing it allows,
     * and is shown before it is turned on, or changed from its default.
     */
    readonly risk?: readonly string[];
    /** Defined, but nothing in the editor on the web uses it. Says why. */
    readonly unused?: string;
    /** Not in `preferences.json`: until it is set, it has no value at all. */
    readonly notInDefaults?: true;
    /**
     * Resetting writes the default instead of removing the setting, because
     * the editor gives "never set" a meaning of its own.
     */
    readonly keepOnReset?: true;
}

export interface BooleanPreference extends Common<boolean> {
    readonly type: "boolean";
}

/** A whole number. */
export interface IntegerPreference<T extends number | null = number | null> extends Common<T> {
    readonly type: "integer";
    readonly min: number;
    readonly max: number;
    readonly unit?: string;
    /** If `null` is allowed: what it means. */
    readonly none?: string;
}

/** One of a list: fixed, or the names of the themes that are installed. */
export interface ChoicePreference<T extends string = string> extends Common<T> {
    readonly type: "choice";
    readonly options: Readonly<Record<T, string>> | ThemeKind;
}

export type ThemeKind = "editorThemes" | "windowThemes";

export interface TextPreference extends Common<string> {
    readonly type: "text";
    readonly maxLength: number;
    /** The value is the source of a JavaScript regular expression, used with the flag "i" only. Empty: the default. */
    readonly regularExpression?: true;
}

/**
 * A list of file name patterns. The user's entries are added to the defaults;
 * `"!x"` takes `x` out (see the merge rules in `types/config.ts`).
 */
export interface PatternsPreference extends Common<readonly string[]> {
    readonly type: "patterns";
}

export type Preference = BooleanPreference | IntegerPreference | ChoicePreference | TextPreference | PatternsPreference;

/* Each of these adds the type, and keeps the exact type of the default. */
type Definition<P> = Omit<P, "type">;
const boolean = (definition: Definition<BooleanPreference>): BooleanPreference => ({ ...definition, type: "boolean" });
const integer = <T extends number | null = number>(definition: Definition<IntegerPreference<T>>): IntegerPreference<T> =>
    ({ ...definition, type: "integer" });
const choice = <T extends string>(definition: Definition<ChoicePreference<T>>): ChoicePreference<T> =>
    ({ ...definition, type: "choice" });
const text = (definition: Definition<TextPreference>): TextPreference => ({ ...definition, type: "text" });
const patterns = (definition: Definition<PatternsPreference>): PatternsPreference => ({ ...definition, type: "patterns" });

/** Patterns become regular expressions: bounds their number and their wildcards. */
function boundedPatterns(value: unknown): boolean {
    return Array.isArray(value) && value.length <= 20 &&
        value.every((pattern) => typeof pattern === "string" && pattern.length <= 100 && pattern.split("*").length <= 4);
}

/**
 * The names that nobody in a session gets, unless the user says otherwise (preference
 * "hostHiddenFiles"; `fs/session_host_folder.ts` applies it, one name at a time).
 * In this order: .env and its other spellings; keys and key stores; id_ without an
 * extension; where programs keep a login; then any endings of a copy of one of these.
 */
export const DEFAULT_HIDDEN_FILES = "^(" + [
    "\\.env([^a-z].*|rc)?", ".*\\.env", "\\.dev\\.vars.*",
    ".*\\.(pem|key|p12|pfx|ppk|jks|keystore|kdbx)", "id_[^.]*",
    "[._]netrc", "\\.(npmrc|pypirc|pgpass|my\\.cnf|htpasswd|git-credentials|dockercfg)",
    "(credentials|secrets)\\.(json|ya?ml|toml)", ".*\\.(tfvars|tfstate)"
].join("|") + ")(\\.(bak\\d*|backup|old|orig|save|sw[a-p]|tmp)|~)*$";

export const PREFERENCES = {
    /* ---- Editing */
    tabSize: integer({
        label: "Tab size", description: "Columns that a tab or one level of indentation takes.",
        group: "Editing", default: 4, min: 1, max: 16, unit: "columns", untrustedProject: true
    }),
    useSoftTabs: boolean({
        label: "Indent with spaces", description: "The Tab key inserts spaces instead of a tab character.",
        group: "Editing", default: true, untrustedProject: true
    }),
    detectIndentation: boolean({
        label: "Detect indentation", description: "Use the indentation that a file already has when it is opened.",
        group: "Editing", default: true, untrustedProject: true
    }),
    autoIndentOnPaste: boolean({
        label: "Indent pasted text", description: "Adjust the indentation of pasted text to where it is pasted.",
        group: "Editing", default: true
    }),
    wordWrap: boolean({
        label: "Word wrap", description: "Show long lines on several rows. The file is not changed.",
        group: "Editing", default: false, untrustedProject: true
    }),
    wordWrapColumn: integer<number | null>({
        label: "Word wrap column", description: "Where word wrap breaks lines, at the latest.",
        group: "Editing", default: null, min: 20, max: 1000, unit: "columns", none: "the width of the window",
        untrustedProject: true
    }),
    indentWrappedLines: boolean({
        label: "Indent wrapped lines",
        description: "With word wrap on, a long line goes on under its indentation (code: one level more), not at the left edge.",
        group: "Editing", default: false
    }),
    behaviorsEnabled: boolean({
        label: "Close brackets and quotes", description: "Typing an opening bracket or quote adds the closing one.",
        group: "Editing", default: true
    }),
    wrapBehaviorsEnabled: boolean({
        label: "Wrap the selection", description: "Typing a bracket or quote puts the selected text between two of them.",
        group: "Editing", default: false
    }),
    trimWhitespaceOnSave: boolean({
        label: "Trim spaces when saving", description: "Remove spaces and tabs at the ends of lines when a file is saved.",
        group: "Editing", default: false
    }),
    trimEmptyLines: boolean({
        label: "Trim lines without text", description: "Trimming also empties lines that hold only spaces and tabs.",
        group: "Editing", default: true
    }),
    keybinding: choice<"zed" | "vim">({
        label: "Key bindings", description: "The style of the editing keys.",
        group: "Editing", default: "zed", options: { zed: "Zed", vim: "Vim" }
    }),

    /* ---- Appearance */
    editorTheme: choice<string>({
        label: "Editor theme", description: "Colours of the text.",
        group: "Appearance", default: "zed_dark", options: "editorThemes"
    }),
    windowTheme: choice<string>({
        label: "Window theme", description: "Colours of what surrounds the text.",
        group: "Appearance", default: "zed_dark", options: "windowThemes"
    }),
    fontSize: integer({
        label: "Font size", description: "Size of the text.",
        group: "Appearance", default: 12, min: 6, max: 72, unit: "px"
    }),
    fontFamily: text({
        label: "Font", description: "Font names in order of preference, separated by commas. The first one installed is used.",
        group: "Appearance", default: "'Monaco', 'Menlo', 'Ubuntu Mono', 'Consolas', 'source-code-pro', monospace", maxLength: 500
    }),
    showGutter: boolean({
        label: "Line numbers", description: "Show the margin with line numbers, warnings and fold marks.",
        group: "Appearance", default: true, untrustedProject: true
    }),
    showFoldWidgets: boolean({
        label: "Fold marks", description: "Show marks in the margin that fold blocks of code.",
        group: "Appearance", default: true, untrustedProject: true
    }),
    showInvisibles: boolean({
        label: "Invisible characters", description: "Show spaces, tabs and line ends.",
        group: "Appearance", default: false, untrustedProject: true
    }),
    displayIndentGuides: boolean({
        label: "Indentation guides", description: "Show a vertical line at each level of indentation.",
        group: "Appearance", default: true, untrustedProject: true
    }),
    showPrintMargin: boolean({
        label: "Right margin line", description: "Show a vertical line at the right margin column.",
        group: "Appearance", default: true, untrustedProject: true
    }),
    printMarginColumn: integer({
        label: "Right margin column", description: "Where the right margin line is.",
        group: "Appearance", default: 80, min: 1, max: 1000, unit: "columns", untrustedProject: true
    }),
    highlightActiveLine: boolean({
        label: "Highlight the current line", description: "Mark the line that the cursor is on.",
        group: "Appearance", default: true, untrustedProject: true
    }),
    highlightGutterLine: boolean({
        label: "Highlight the current line number", description: "Mark the number of the line that the cursor is on.",
        group: "Appearance", default: true, untrustedProject: true
    }),
    highlightSelectedWord: boolean({
        label: "Highlight the selected word", description: "Mark other places where the selected word occurs.",
        group: "Appearance", default: true, untrustedProject: true
    }),
    dimInactiveEditors: boolean({
        label: "Dim inactive splits", description: "Show only the split that has the cursor at full strength.",
        group: "Appearance", default: true
    }),
    persistentTree: boolean({
        label: "Always show the file tree", description: "Keep the file tree open on the left.",
        group: "Appearance", default: false
    }),
    showMenus: boolean({
        label: "Menu bar", description: "Show a menu bar with common commands at the top.",
        group: "Appearance", default: false, notInDefaults: true, keepOnReset: true
    }),
    nativeScrollBars: boolean({
        label: "Native scroll bars", description: "Use the scroll bars of the system instead of thin ones.",
        group: "Appearance", default: false
    }),
    animatedScroll: boolean({
        label: "Animated scrolling", description: "Glide to a distant line instead of jumping there.",
        group: "Appearance", default: true
    }),
    scrollPastEnd: boolean({
        label: "Scroll past the end", description: "Allow the last line to be scrolled up to the top.",
        group: "Appearance", default: false, untrustedProject: true
    }),
    scrollSpeed: integer({
        label: "Scroll speed", description: "How far the mouse wheel or touchpad scrolls. More is faster.",
        group: "Appearance", default: 2, min: 1, max: 20
    }),

    /* ---- Files and projects */
    saveTimeout: integer({
        label: "Save after", description: "How long after the last change a file is saved. 0 turns automatic saving off.",
        // The editor takes everything below 1 as "off": such a value must stay valid
        group: "Files and projects", default: 2000, min: -1, max: 3_600_000, unit: "ms"
    }),
    globalAutoRevert: boolean({
        label: "Reload changed files", description: "Load a file again when another program changes it. Files with unsaved changes always ask.",
        group: "Files and projects", default: true
    }),
    gotoExclude: patterns({
        label: "Hidden files", description: "Files left out of the file list, tree and search. * stands for any text.",
        group: "Files and projects", default: ["*/.git/*", "*/.zedstate", "*/.DS_Store"],
        untrustedProject: true, untrustedCheck: boundedPatterns
    }),
    hygienicMode: boolean({
        label: "Leave no state file", description: "Do not remember open files and cursors in a .zedstate file in the project.",
        group: "Files and projects", default: false
    }),
    sessionName: text({
        label: "Name in shared sessions",
        description: "What the other devices in a shared session see. Until you set it: the name of your system and \"jZed\".",
        group: "Files and projects", default: "jZed", maxLength: 40, notInDefaults: true
    }),
    recentFolderHistory: integer({
        label: "Recent projects", description: "How many projects the project picker remembers.",
        group: "Files and projects", default: 10, min: 0, max: 100, unit: "projects"
    }),

    /* ---- Code completion */
    autoTriggerCompletion: boolean({
        label: "Complete after a dot", description: "Open completion after characters such as \".\", depending on the language.",
        group: "Code completion", default: true
    }),
    continuousCompletion: boolean({
        label: "Complete while typing", description: "Open completion without pressing Tab.",
        group: "Code completion", default: false
    }),
    continuousCompletionDelay: integer({
        label: "Completion delay", description: "How long after typing completion while typing opens.",
        group: "Code completion", default: 250, min: 0, max: 10_000, unit: "ms"
    }),

    /* ---- Security */
    allowRemoteScripts: boolean({
        label: "Allow remote scripts", description: "Let commands in your configuration run scripts from web addresses.",
        group: "Security", default: false, notInDefaults: true,
        risk: [
            "Commands in your configuration will be able to load their code from other web sites each time they run.",
            "Whoever controls such a site can change that code at any time, and it can read and change the files of the project you have open.",
            "Leave this off unless you wrote such a command yourself."
        ]
    }),
    autoUpdatePackages: boolean({
        label: "Update extensions automatically", description: "Download new versions of extensions when the editor starts, without asking.",
        group: "Security", default: false, notInDefaults: true,
        risk: [
            "New versions of extensions will be downloaded and used without asking, including ones that replace extensions shipped with the editor.",
            "They are not checked or signed. An extension can read and change the files of the project you have open."
        ]
    }),
    joinSessions: boolean({
        label: "Shared sessions (experimental)",
        description: "Join a folder that you share from another of your devices with aceedit, and edit its text files there and here at the same time.",
        group: "Security", default: false, notInDefaults: true,
        risk: [
            "This is for your own devices. Everybody in a session can read and change all text files in its folder.",
            "During development the editor uses the relay server at aceedit.net, while you join and while such a project is open. Names and text are encrypted on the way; the server sees addresses, times and sizes.",
            "A copy of the files is kept in this browser, not encrypted, until the session ends or you forget it."
        ]
    }),

    hostSessions: boolean({
        label: "Share folders with devices (experimental)",
        description: "Share the folder that is open with devices that you invite. They can read and change its text files while you do.",
        group: "Security", default: false, notInDefaults: true,
        risk: [
            "Letting a device in is like giving its user your keyboard for that folder: they can read and change every text file in it, and what they change is written to your disk.",
            "Nothing is shared by turning this on. You choose a folder each time, with \"Share This Folder\", and invite each device with a link and four digits.",
            "Files that often hold passwords are hidden from them, such as .env and *.pem; you can change which. Passwords in other files are not found.",
            "During development the editor uses the relay server at aceedit.net while you share. Names and text are encrypted on the way; the server sees addresses, times and sizes."
        ]
    }),

    hostHiddenFiles: text({
        label: "Files hidden from guests",
        description: "Files hidden from devices you share a folder with: a regular expression, tried on each file and folder name, " +
            "ignoring capitals. Empty means the default; (?!) matches nothing. .git, .ssh and similar are always hidden and are not " +
            "part of this. Changing it stops sharing.",
        group: "Security", default: DEFAULT_HIDDEN_FILES, maxLength: 1000, regularExpression: true, notInDefaults: true,
        risk: [
            "Guests can read and change every text file whose name this expression does not match, apart from the names that are always hidden.",
            "An expression that matches too little shows them files with passwords or keys."
        ]
    }),

    /* ---- No effect at present */
    zedremServer: text({
        label: "Remote editing server", description: "Address of the server for remote editing.",
        group: "No effect at present", default: "wss://remote.zedapp.org:443", maxLength: 500,
        unused: "Remote editing is not available in the browser yet.",
        risk: ["Files that you edit remotely pass through this server, and whoever runs it could read them."]
    }),
    hygienicModeRemote: boolean({
        label: "Leave no state file in remote projects", description: "The same as \"Leave no state file\", for remote projects.",
        group: "No effect at present", default: true, unused: "Remote editing is not available in the browser yet."
    }),
    previewDelay: integer({
        label: "Preview delay", description: "How long after typing the preview is updated.",
        group: "No effect at present", default: 500, min: 0, max: 60_000, unit: "ms",
        unused: "The editor no longer uses it."
    }),
    defaultMode: text({
        label: "Default file type", description: "For files whose type is not known.",
        group: "No effect at present", default: "ace/mode/text", maxLength: 100, unused: "The editor no longer uses it."
    }),
    spellCheck: boolean({
        label: "Check spelling", description: "Mark misspelled words.",
        group: "No effect at present", default: false, notInDefaults: true, unused: "The editor has no spelling checker any more."
    })
} satisfies Record<string, Preference>;

export type PreferenceName = keyof typeof PREFERENCES;

/** The type of each preference's value. */
export type PreferenceValues = {
    -readonly [Name in PreferenceName]: (typeof PREFERENCES)[Name] extends Common<infer T> ? T extends readonly string[] ? string[] : T : never;
};

export const PREFERENCE_NAMES = Object.keys(PREFERENCES) as PreferenceName[];

/** The entry for a name that may come from anywhere, or `null`. */
export function preferenceNamed(name: string): Preference | null {
    return Object.hasOwn(PREFERENCES, name) ? PREFERENCES[name as PreferenceName] : null;
}

/** Security-relevant preferences: no project and no extension may set them. */
export const USER_ONLY: readonly string[] = PREFERENCE_NAMES.filter((name) => preferenceNamed(name)!.risk);

/** The names of the themes in the current configuration. */
export type ThemeNames = Readonly<Record<ThemeKind, readonly string[]>>;

/** What a value has to be, as the end of the sentence "It must be ...". */
export function expectation(preference: Preference): string {
    switch (preference.type) {
        case "boolean":
            return "true or false";
        case "integer":
            return `a whole number from ${Math.max(0, preference.min)} to ${preference.max}` + (preference.none ? ", or empty" : "");
        case "choice":
            return typeof preference.options === "string" ? "the name of an installed theme" :
                "one of " + Object.keys(preference.options).join(", ");
        case "text":
            return `${preference.regularExpression ? "a regular expression" : "text"} of at most ${preference.maxLength} characters`;
        case "patterns":
            return "a list of file name patterns";
    }
}

/**
 * Whether `value` can be used for this preference. Without `themes`, any
 * string passes as a theme name.
 */
export function isValid(preference: Preference, value: unknown, themes?: ThemeNames): boolean {
    switch (preference.type) {
        case "boolean":
            return typeof value === "boolean";
        case "integer":
            return value === null ? preference.none !== undefined :
                Number.isInteger(value) && (value as number) >= preference.min && (value as number) <= preference.max;
        case "choice":
            return typeof value === "string" && (typeof preference.options === "string" ?
                !themes || themes[preference.options].includes(value) : Object.hasOwn(preference.options, value));
        case "text":
            return typeof value === "string" && value.trim() !== "" && value.length <= preference.maxLength &&
                !/[\u0000-\u001f\u007f]/.test(value) && (!preference.regularExpression || expressionProblem(value) === null);
        case "patterns":
            return Array.isArray(value) && value.length <= 200 && value.every((pattern) =>
                typeof pattern === "string" && /^!?[^!]/.test(pattern) && pattern.length <= 200);
    }
}

/** Why this is not a regular expression, in the engine's words, or null */
export function expressionProblem(source: string): string | null {
    try {
        new RegExp(source, "i");
        return null;
    } catch (error) {
        return (error as Error).message.replace(/^.*\/[a-z]*: /s, "");
    }
}

/**
 * The expression for hidden files that counts, given what the user has stored:
 * the default for nothing, and for what cannot be used (`invalid`). Never "hide nothing".
 */
export function hiddenInForce(stored: unknown): { expression: string; invalid: boolean } {
    if (isValid(PREFERENCES.hostHiddenFiles, stored)) {
        return { expression: stored as string, invalid: false };
    }
    return { expression: DEFAULT_HIDDEN_FILES, invalid: stored !== undefined && !(typeof stored === "string" && stored.trim() === "") };
}

/** Whether a value may stand in a configuration file. Names that the schema does not know can have any value. */
export function isUsable(name: string, value: unknown, themes?: ThemeNames): boolean {
    const preference = preferenceNamed(name);
    return preference === null || isValid(preference, value, themes);
}

/**
 * The preferences to use: those of `preferences`, with the default in place of
 * each value that is not valid. Changes nothing in the argument.
 */
export function withDefaultsForInvalid(preferences: Readonly<Record<string, unknown>>, themes?: ThemeNames): Record<string, unknown> {
    return Object.fromEntries(Object.entries(preferences).map(([name, value]) =>
        [name, isUsable(name, value, themes) ? value : preferenceNamed(name)!.default]));
}

/** The nearest number that is allowed. */
export function clamp(name: string, value: number): number {
    const preference = preferenceNamed(name);
    return preference?.type === "integer" ? Math.min(preference.max, Math.max(preference.min, value)) : value;
}

/** For each preference that an untrusted project may set, the test of its value. */
export function untrustedChecks(): Record<string, (value: unknown) => boolean> {
    return Object.fromEntries(PREFERENCE_NAMES.flatMap((name) => {
        const preference: Preference = PREFERENCES[name];
        return preference.untrustedProject ? [[name, (value: unknown) =>
            isValid(preference, value) && (preference.untrustedCheck?.(value) ?? true)]] : [];
    }));
}

/* --------------------------------------------------------------- list values */

/** What the user's entries make of the default list, by the rule of `superExtend` in `config.js`. */
export function mergePatterns(own: readonly string[], defaults: readonly string[]): string[] {
    const removed = new Set(own.filter((entry) => entry.startsWith("!")).map((entry) => entry.slice(1)));
    const added = own.filter((entry) => !entry.startsWith("!"));
    return [...added, ...defaults.filter((entry) => !removed.has(entry) && !added.includes(entry))];
}

/** The opposite: the entries to save so that the merged list is `wanted`. */
export function ownPatterns(wanted: readonly string[], defaults: readonly string[]): string[] {
    return [...new Set(wanted.filter((entry) => !defaults.includes(entry))),
        ...defaults.filter((entry) => !wanted.includes(entry)).map((entry) => "!" + entry)];
}
