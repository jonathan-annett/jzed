/**
 * The configuration documents (`app/config/default/*.json`, package
 * `config.json`, `/user.json`, a project's `/zedconfig.json`) and their merged
 * form, as read by `app/js/config.js`. All are JSON5.
 *
 * Merge rules (`superExtend` in `config.js`): objects merge recursively,
 * arrays concatenate without duplicates, a string element `"!x"` removes `x`,
 * and for any other conflicting value the document merged FIRST wins. The
 * order is: project `/zedconfig.json`, then `/user.json`, then everything they
 * import. So a project overrides the user. Sibling imports are read in
 * parallel and merged as they arrive, so conflicts between them are resolved
 * by load timing.
 *
 * PROJECT TRUST (`app/js/lib/project_trust.js`). The above describes a trusted
 * or built-in project, whose file is still filtered: never the security
 * preferences (`allowRemoteScripts`, `autoUpdatePackages`, `joinSessions`, `zedremServer`),
 * and, unless built-in, no command with a script outside the configuration
 * filesystem and no package that is not installed. Of an untrusted project's
 * file only an allow-list of preferences and file extension mappings is laid
 * over the finished configuration.
 */
import type { FsCapabilities } from "./fs";
import type { PreferenceName, PreferenceValues } from "../js/preferences/schema";

/** Names that a command can ask for in `inputs`, and the value it receives. */
export interface InputValues {
    preferences: Preferences;
    cursor: import("./ace").Position;
    cursors: import("./ace").Position[];
    /** Character offset of the cursor, counting one per newline. */
    cursorIndex: number;
    isInsertingSnippet: boolean;
    lines: string[];
    scrollPosition: ScrollPosition;
    selectionRange: import("./ace").Range;
    selectionText: string;
    text: string;
    modeName: string;
    mode: ZedMode;
}

export type InputableName = keyof InputValues;

export interface ScrollPosition {
    scrollTop: number;
    scrollLeft: number;
}

/** A command implemented by a script that runs in the sandbox. */
export interface CommandSpec {
    /**
     * Module to load. A leading "/" is a path in the configuration filesystem;
     * "./" is made absolute against the importing file (but not in a project's
     * `/zedconfig.json`); anything else is passed to the worker's loader as a
     * URL.
     */
    scriptUrl: string;
    /** Shown in the command reference. */
    doc?: string;
    /** Inputs to collect from the session and pass as `info.inputs`. */
    inputs?: Partial<Record<InputableName, boolean>>;
    /** Free-form settings that only the script understands. */
    options?: unknown;
    /** Hidden from the command prompt and menus. */
    internal?: boolean;
    /** Allowed in read-only documents. */
    readOnly?: boolean;
    /** Name of the worker to run in; `"default"` when absent. */
    sandbox?: string;
    /** Every key listed must be true in `fs.getCapabilities()` to be visible. */
    requiredCapabilities?: FsCapabilities;
    /**
     * Any other key is passed through to the script as `info.<key>`, e.g.
     * `preference`, `amount`, `value`, `go`, `destination`, `routes`.
     */
    [argument: string]: unknown;
}

/**
 * A command entry as written in one document. A document may give only part
 * of a command (for example just `options`) that is completed by merging.
 */
export type CommandSpecFragment = Partial<CommandSpec>;

/** A key string, `"Ctrl-G|Alt-G"` for alternatives, or one per platform. */
export type KeyBinding = string | { mac: string; win: string };

/** Command name to key. */
export type KeyMap = Record<string, KeyBinding>;

/** The events for which commands can be registered as handlers. */
export type HandlerName =
    | "change"
    | "save"
    | "check"
    | "index"
    | "preview"
    | "click"
    | "configchanged"
    | "complete"
    | "action";

/** Handler name to the command names to run. */
export type HandlerMap = Partial<Record<HandlerName, string[]>>;

/**
 * The preferences of the editor, with the types of their values. They are
 * described, one by one, in `app/js/preferences/schema.ts`. Those marked
 * `notInDefaults` there have no value until they are set.
 */
export type KnownPreferences = PreferenceValues;

export type { PreferenceName };

/** Preferences, including ones that only extensions know. */
export type Preferences = Partial<KnownPreferences> & { [name: string]: unknown };

/** A mode as written in a configuration document. */
export interface ModeSpec {
    /** Display name. */
    name?: string;
    /** `ace/mode/...`, or `mode/commit` / `mode/zed_ui` (no others load). */
    highlighter?: string;
    /** File extensions without the dot; may contain dots. */
    extensions?: string[];
    /** Exact file names, including `zed::` document names. */
    filenames?: string[];
    /** Text that, in a `#!` first line, selects this mode. */
    shebangs?: string[];
    /** Strings that, when typed, open completion. */
    completionTriggers?: string[];
    commands?: Record<string, CommandSpecFragment>;
    handlers?: HandlerMap;
    preferences?: Preferences;
    keys?: KeyMap;
    events?: Record<string, unknown>; // TODO(types): defaulted to {} but never read
}

/**
 * A mode after `modes.js` has normalised it (it adds `language` and empty
 * maps in place to the configuration objects).
 */
export interface ZedMode extends ModeSpec {
    /** The key in `modes`. */
    language: string;
    name: string;
    highlighter: string;
    commands: Record<string, CommandSpec>;
    handlers: HandlerMap;
    preferences: Preferences;
    keys: KeyMap;
    /** True only for the built-in plain text fallback. */
    isFallback?: boolean;
}

/** An editor or window theme. */
export interface ThemeSpec {
    /** Display name, used in the command name. */
    name: string;
    /** Path or paths in the configuration filesystem; normalised to an array. */
    css: string[];
    /** Editor themes only. */
    dark?: boolean;
    /** Editor themes only: class set on `<body>`. */
    cssClass?: string;
}

/** The theme as written, before `css` is normalised. */
export type ThemeSource = Omit<ThemeSpec, "css"> & { css: string | string[] };

/** An IndexedDB object store to create. */
export interface ObjectStoreSpec {
    keyPath: string | string[];
    autoIncrement?: boolean;
    indexes?: Record<string, { keyPath: string | string[]; unique?: boolean; multiEntry?: boolean }>;
}

/** Store name to definition. Any change wipes and recreates the database. */
export type DatabaseSchema = Record<string, ObjectStoreSpec>;

/** One configuration file. */
export interface ConfigDocument {
    /** Paths in the configuration filesystem; "./" is relative to this file. */
    imports?: string[];
    preferences?: Preferences;
    modes?: Record<string, ModeSpec>;
    commands?: Record<string, CommandSpecFragment>;
    handlers?: HandlerMap;
    keys?: KeyMap;
    /**
     * Package URIs such as `gh:owner/name`; each imports
     * `/packages/gh/owner/name/config.json`. A document with `packages` must
     * also have `imports`, or the load throws.
     */
    packages?: string[];
    databases?: DatabaseSchema;
    editor_themes?: Record<string, ThemeSource>;
    window_themes?: Record<string, ThemeSource>;
    /** In the shipped `/user.json`; nothing reads it. */
    themes?: Record<string, unknown>; // TODO(types): unused
}

/** The merged result returned by `config.getConfiguration()`. */
export interface ExpandedConfiguration {
    preferences: Preferences;
    /** Normalised in place by the modes service after `configchanged`. */
    modes: Record<string, ZedMode>;
    commands: Record<string, CommandSpec>;
    handlers: HandlerMap;
    keys: KeyMap;
    packages: string[];
    databases: DatabaseSchema;
    editor_themes: Record<string, ThemeSpec>;
    window_themes: Record<string, ThemeSpec>;
    themes?: Record<string, unknown>; // TODO(types): unused
}

/** A package's `package.json`, as used by the package manager. */
export interface PackageManifest {
    name: string;
    uri: string;
    version: string;
    description: string;
    files: string[];
}
