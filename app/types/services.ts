/**
 * The service registry: an Architect-style plugin system (`app/dep/architect.js`,
 * plugins listed in `app/js/plugins.js`).
 *
 * A plugin is a function `(options, imports, register)` with `consumes` and
 * `provides` lists. Plugins are set up one at a time in dependency order; the
 * next starts only when `register` has been called, which may be later (the
 * fs backends, `windows`, `background`). `imports` holds the consumed services.
 * Services not listed in `consumes` are often fetched later with
 * `zed.getService(name)`; those are real dependencies too.
 *
 * Lifecycle, for the application built by `boot.js`:
 * 1. all plugins are set up (commands are defined, events declared);
 * 2. `window.zed` is assigned;
 * 3. every service with a `hook()` method has it called, in registration
 *    order: subscribe to events here;
 * 4. then every service with `init()`: start work and emit events here.
 * Both are synchronous, their results are ignored, and an exception aborts the
 * boot. `zed` does not exist during setup. The small private apps built inside
 * `config.web.js` and `configfs.web.js` never call `hook` or `init`.
 *
 * `register` also sets `service.name` to the service name on every non-function
 * service.
 */
import type { AceEditor, Range, ZedSession } from "./ace";
import type {
    CommandSpec, ExpandedConfiguration, HandlerName, InputableName, KeyMap, KnownPreferences,
    PreferenceName, Preferences, ThemeSpec, ZedMode, HandlerMap, DatabaseSchema
} from "./config";
import type { SavedHistory } from "../js/lib/undo_history";
import type { PairingOutcome } from "../js/session/index";
import type { PreferenceSources } from "../js/preferences/state";
import type { ZedEventBus } from "./events";
import type { FileSystemBackend, FsCapabilities, FsPath } from "./fs";
import type {
    BackgroundService, ConfigFsService, HistoryService, HttpRequestHandler, LocalStoreService,
    SandboxService, WebServerService, WindowService, WindowsService
} from "./platform";
import type { CommandFacts } from "../js/sandbox/policy";
import type { Origin, Principal } from "../js/sandbox/principal";
import type { SymbolQuery, SymbolRecord, SymbolTag } from "./sandbox";

/* ----------------------------------------------------------------- database */

/** An object store or index of `app/dep/zedb.js`. */
export interface ZedbReadable {
    get(key: IDBValidKey): Promise<unknown>;
    getAll(range?: IDBKeyRange | null, options?: { limit?: number; direction?: IDBCursorDirection }): Promise<unknown[]>;
    /** `(op, value)` or `(op, value, op, value)`, then optional options. */
    query(...operands: unknown[]): Promise<unknown[]>;
}

export interface ZedbStore extends ZedbReadable {
    add(value: object): Promise<IDBValidKey>;
    put(value: object): Promise<IDBValidKey>;
    delete(key: IDBValidKey): Promise<unknown>;
    index(name: string): ZedbReadable;
}

/** The wrapper around `IDBDatabase` returned by the `db` service. */
export interface ZedbDatabase {
    getObjectStoreNames(): DOMStringList;
    /** Opens a new transaction for each call. */
    readStore(name: string): ZedbStore;
    writeStore(name: string): ZedbStore;
    close(): void;
}

/* ----------------------------------------------------------------- services */

/** An entry of a filter box result list. */
export interface FilterResult {
    name: string;
    path: string;
    score?: number;
    meta?: string;
    icon?: string;
    /** Set by the filter box from `name`. */
    caption?: string;
}

export interface FilterBoxOptions {
    placeholder?: string;
    /** Initial input. */
    text?: string;
    /** Pressing space in an empty input inserts its directory. */
    currentPath?: FsPath;
    filter(phrase: string): Promise<FilterResult[]>;
    /** Returns HTML. */
    hint?(phrase: string, results: FilterResult[]): string;
    onChange?(phrase: string, selectedPath: string | null): void;
    onSelect(selection: string, phrase: string): void;
    onCancel?(): void;
}

export interface PromptOptions {
    /** Pixels, default 300. */
    width?: number;
    /** Pixels, default 100. */
    height?: number;
    /** Plain text. */
    message?: string;
    /** Omit for a dialog without an input field. */
    input?: string;
    /** Return and Esc do not answer it. */
    clickOnly?: boolean;
}

/** `ui`: dialogs and overlays. */
export interface UiService {
    filterBox(options: FilterBoxOptions): void;
    /** Closes the goto and command bar, if it is open, without choosing. */
    closeFilterBox(): void;
    /**
     * Input text, `true` (OK, no input field) or `undefined` (cancel). One
     * dialog is shown at a time; later ones wait.
     */
    prompt(options: PromptOptions): Promise<string | true | undefined>;
    /** `message` is inserted as text. */
    blockUI(message: string, noSpinner?: boolean): void;
    unblockUI(): void;
    showWebview(url: string): void;
    hideWebview(): void;
}

/** A command implemented in the editor. */
export interface CommandDefinition {
    /** Runs on an editor and session; `argument` is command specific. */
    exec(edit: AceEditor, session: ZedSession, argument?: unknown): unknown; // TODO(types): per command
    doc?: string;
    /** Set by `define` and `defineConfig`. */
    name?: string;
    readOnly?: boolean;
    internal?: boolean;
    requiredCapabilities?: FsCapabilities;
    /** Extension code and event handlers may not run it, and configuration cannot redefine it. */
    userOnly?: boolean;
    /** For built-in commands: while it says false, the command is in no list and no menu. */
    available?(): boolean;
    /** For built-in commands: why it can do nothing in this project. A menu shows it, disabled, with the reason. */
    refusal?(): string | null;
    /** For built-in commands: a key that works without any configuration. See `getCoreKeys`. */
    key?: { readonly mac: string; readonly win: string };
    /** ACE: how to run with several cursors. */
    multiSelectAction?: "forEach" | ((edit: AceEditor, argument?: unknown) => void);
    scrollIntoView?: boolean | "cursor" | "animate" | "selectionPart" | "center";
    /** For commands implemented by a script, instead of `exec`: see `CommandService.execWith`. */
    sandboxed?(session: ZedSession, context?: CommandContext): Promise<unknown>; // TODO(types): per command
    /** Contributed by a mode, not built into the editor. */
    fromMode?: boolean;
    /** Per-mode implementations, for commands that modes contribute. */
    modeCommand?: Record<string, CommandSpec>;
}

/** How a command implemented by a script is run. Built-in commands ignore it. */
export interface CommandContext {
    /** Extra arguments. They do not replace `scriptUrl`, `sandbox` or `inputs`. */
    info?: object;
    /** The extension that asked for it; a restricted one lends the command its own rights. */
    caller?: Principal;
    /** Run by an event: the user is not told if it fails. */
    background?: boolean;
}

/** `command`: the registry of everything that can be run by name. */
export interface CommandService {
    hook(): void;
    define(name: string, definition: CommandDefinition): void;
    /** For configuration commands; these are all dropped on reload and win over `define`. */
    defineConfig(name: string, definition: CommandDefinition): void;
    lookup(name: string): CommandDefinition | undefined;
    /** The `key` of every built-in command that has one. Configuration can change but not take them. */
    getCoreKeys(): KeyMap;
    /** Drops all commands that modes contributed. */
    resetModeCommands(): void;
    /** For the rules on extension code (`sandbox/policy.ts`). */
    facts(name: string): CommandFacts;
    /** As `exec`, but not only for the user: see {@link CommandContext}. */
    execWith(context: CommandContext, name: string, edit: AceEditor, session: ZedSession): Promise<unknown>; // TODO(types): per command
    /** Runs a script; logs a failure, shows it to the user if they ran it, and rejects. */
    runScript(name: string, spec: CommandSpec, session: ZedSession, context?: CommandContext): Promise<unknown>; // TODO(types): per command
    isUserOnly(name: string): boolean;
    /** `checkAvailabilityOnly` also accepts internal commands. */
    isVisible(session: Pick<ZedSession, "mode">, command: CommandDefinition, checkAvailabilityOnly?: boolean): boolean | CommandSpec | undefined;
    /**
     * Runs a command for the user. Throws a TypeError for an unknown name.
     * Failures of script commands are logged, shown, and resolve `undefined`.
     */
    exec(name: string, edit: AceEditor, session: ZedSession, argument?: unknown): Promise<unknown>; // TODO(types): per command
    /**
     * The key to show for a command: the first of its bindings for this
     * platform that a browser tab lets the page have (`lib/reserved_keys.ts`).
     */
    identifyCurrentKey(name: string): string | undefined;
    /**
     * Why a built-in command that changes text does not run in this editor now, or null: the project is read only
     * (`fs.refuses.edit`), the editor takes no typing, and the command is not marked `readOnly`. The rule that a key
     * follows for every read-only document, here for the menus, the command box and extensions as well.
     */
    readOnlyRefusal(definition: CommandDefinition | undefined, edit: AceEditor | undefined): string | null;
    /** Configuration commands first; names can appear twice. */
    allCommands(): string[];
}

/** What is saved per open file in `/.zedstate`. */
export interface SessionState {
    scrollTop: number;
    scrollLeft: number;
    selection: Range;
    lastUse?: number;
    /** The latest steps of the undo history (`js/lib/undo_history.ts`). */
    history?: SavedHistory;
    /** The same as the releases before that kept it. Written empty, for them; read if there is no `history`. */
    undo?: unknown[];
    redo?: unknown[];
}

/** `editor`: the three ACE editors. */
export interface EditorService {
    hook(): void;
    init(): void;
    setEditorConfiguration(edit: AceEditor): void;
    setSessionConfiguration(session: ZedSession): void;
    updateConfiguration(): void;
    createSession(path: FsPath, content: string): ZedSession;
    /** Shows a session in an editor (default: the active one). */
    switchSession(session: ZedSession, edit?: AceEditor): void;
    isInsertingSnippet(): boolean;
    getActiveEditor(): AceEditor;
    setActiveEditor(edit: AceEditor): void;
    /** The visible editors, or all three with `all`. */
    getEditors(all?: boolean): AceEditor[];
    resizeEditors(): void;
    getActiveSession(): ZedSession;
    getSessionState(session: ZedSession): SessionState;
    setSessionState(session: ZedSession, state: SessionState): void;
    getIdentifierUnderCursor(edit?: AceEditor, pattern?: RegExp): string;
    /** `""` when the cursor is not on an identifier. */
    getIdentifierUnderCursorRange(edit?: AceEditor, pattern?: RegExp): Range | "";
    getPathUnderCursor(edit?: AceEditor): string;
}

/** `title_bar`: path bars and activity messages; driven by events only. */
export interface TitleBarService {
    hook(): void;
}

/** `symbol`: the project symbol index. Calls made before the database is open are queued. */
export interface SymbolService {
    updateSymbols(path: FsPath, symbols: SymbolTag[]): Promise<unknown>; // TODO(types): array of stored keys
    getSymbols(query?: SymbolQuery): Promise<SymbolRecord[]>;
}

/** What became of the project's `/zedconfig.json` in the last load. */
export interface ProjectReport {
    trusted: boolean;
    /** Descriptions of the settings that were left out. */
    ignored: string[];
}

/** `config`: the merged configuration. */
export interface ConfigService {
    hook(): void;
    /** Reloads; loads are queued. Resolves with this service. */
    loadConfiguration(reason?: string): Promise<ConfigService>;
    /** Resolves once a configuration is in force, without loading one. */
    whenLoaded(): Promise<void>;
    /** A preference of the session's mode wins over the global one. */
    getPreference<K extends PreferenceName>(name: K, session?: ZedSession): KnownPreferences[K] | undefined;
    getPreference(name: string, session?: ZedSession): unknown;
    /**
     * `getPreference` changes at once, unless the project overrides it. Saves to
     * `/user.json`, reading it first; if it cannot be read it is left alone and
     * the user is told. Never rejects: resolves to whether it was saved. The
     * rest of the editor follows with a reload as soon as it is written.
     * The value is not checked: see `isUsable` in `js/preferences/schema.ts`.
     */
    setPreference(name: string, value: unknown): Promise<boolean>;
    /** Takes it out of `/user.json`, in the same way. */
    resetPreference(name: string): Promise<boolean>;
    getPreferenceSources(name: string): PreferenceSources;
    togglePreference(name: string, session?: ZedSession): boolean;
    incrementInteger(name: string, amount: number, session?: ZedSession): number;
    getDatabases(): DatabaseSchema;
    getModes(): Record<string, ZedMode>;
    getKeys(): KeyMap;
    getCommands(): Record<string, CommandSpec>;
    getPreferences(): Preferences;
    /** From `/user.json` alone, so a project cannot set it. */
    getUserPreference(name: string): unknown;
    getHandlers(): HandlerMap;
    getEditorTheme(name: string): ThemeSpec | undefined;
    getEditorThemes(): Record<string, ThemeSpec>;
    getWindowTheme(name: string): ThemeSpec | undefined;
    getWindowThemes(): Record<string, ThemeSpec>;
    getConfiguration(): ExpandedConfiguration;
    getProjectReport(): ProjectReport;
    /** Which document defined a command object of this configuration. */
    getOrigin(command: CommandSpec): Origin | undefined;
    /** Whether a package ("gh/user/repo") ships with Zed and is unchanged. */
    isShippedPackage(id: string): boolean;
    /** Call before a file of a package is written or deleted. */
    packageChanged(id: string): void;
}

/** `goto`: the file list and Navigate:Goto. */
export interface GotoService {
    hook(): void;
    init(): void;
    /** Lists the project again and emits `loadedfilelist`. */
    fetchFileList(): Promise<void>;
    /** The list without `gotoExclude` matches. Do not mutate. */
    getFileCache(): FsPath[];
    getFileListKnownTypes(): FsPath[];
}

/** Nested directory names; `true` marks a leaf. */
export interface DirectoryObject {
    [name: string]: DirectoryObject | true;
}

/** `tree`: the file tree. */
export interface TreeService {
    hook(): void;
    buildDirectoryObject(paths: string[], separator: string): DirectoryObject;
}

/** `state`: the editor state kept in `/.zedstate`. */
export interface StateService {
    hook(): void;
    init(): void;
    set(key: string, value: unknown): void;
    /** Keys in use: `window`, `split`, `session.current`, `session.open`, `preview.scrollY`, `recent.commands`. */
    get(key: string): unknown; // TODO(types): a map of the keys above
    /** Never rejects; emits `stateloaded`. */
    load(): Promise<object>;
    /**
     * Ignores a `405` from read-only filesystems. Writes run one at a time.
     * Does nothing if `/.zedstate` exists but could not be read.
     */
    save(): Promise<unknown>; // TODO(types): resolved value is unused
    toJSON(): string;
    reset(): Promise<unknown>; // TODO(types): as save
}

/** `keys`: key bindings; installs them on the editors. */
export interface KeysService {
    hook(): void;
    getCommandKeys(): KeyMap;
}

/** `complete`: completion; driven by events and commands. */
export interface CompleteService {
    hook(): void;
}

/** `session_manager`: open documents, loading and auto-save. */
export interface SessionManagerService {
    /** Built-in documents by `zed::` name, added by `boot.js`. */
    specialDocs: Record<string, ZedSession>;
    hook(): void;
    /**
     * Writes if dirty and writable, after the other reads and writes of that
     * file, and only if the disk still holds what the editor last saw
     * (otherwise the user is asked). Resolves to true if nothing is left to
     * write; never rejects: a failure is shown to the user. `now` writes
     * without looking first, for a page that is going away.
     */
    saveSession(session: ZedSession, options?: { now?: boolean }): Promise<boolean>;
    /** `saveSession` for every open document; true if all are saved. */
    saveAll(): Promise<boolean>;
    hasUnsavedChanges(session: ZedSession): boolean;
    /**
     * Shows a path (optionally `path:locator`), loading it first if needed. A
     * file that does not exist opens as a new empty one. Rejects for any other
     * read failure (after telling the user), an empty path or one ending in "/".
     */
    go(path: string, edit?: AceEditor, previousSession?: ZedSession): Promise<ZedSession>;
    /**
     * Looks at a file that may have changed. A saved document is reloaded
     * (after asking, unless auto-revert is on); unsaved changes are never
     * replaced without asking. `discard` reloads regardless (File:Reload).
     */
    handleChangedFile(path: FsPath, options?: { discard?: boolean }): Promise<void>;
    /** Writes the open document at `path` to `newPath`, then deletes `path`. */
    renameFile(path: FsPath, newPath: FsPath): Promise<void>;
    /** Deletes the file and drops its document. */
    deleteFile(path: FsPath): Promise<void>;
    /** Overwrites `path`, dropping any open document for it. */
    replaceFile(path: FsPath, content: string): Promise<void>;
    /**
     * Binds the open document at `path` to the shared text that `fs.openLive` has for it, if any, once `prepare` has
     * brought that up to date with the file. The document is not saved in between. Rejects if `prepare` does.
     */
    bind(path: FsPath, prepare: () => Promise<void>): Promise<void>;
    /**
     * For a project that is about to be made read only: no editor takes typing from now on, and what is unsaved is
     * saved. Resolves to true if nothing is left to write. Call `refusalsChanged` afterwards in any case.
     */
    holdAndSave(): Promise<boolean>;
    /** `fs.refuses` is another than before: the open documents and the editors follow what it says of "edit". */
    refusalsChanged(): void;
    /** The opposite: an ordinary document again. `base`: the text that the file is known to have. */
    unbind(path: FsPath, base: string | undefined): Promise<unknown>;
    /** Writes `text` beside `path`, as `path.bak` or the next free name, which it resolves to. */
    backup(path: FsPath, text: string): Promise<FsPath>;
    getSession(path: FsPath): ZedSession | undefined;
    /** The live map, without `specialDocs`. */
    getSessions(): Record<string, ZedSession>;
    deleteSession(path: FsPath): void;
}

/** `modes`: language modes. */
export interface ModesService {
    hook(): void;
    allModes(): string[];
    get(language: string): ZedMode | undefined;
    /** By path, then shebang, else the plain text fallback. */
    getModeForSession(session: ZedSession): ZedMode | undefined;
    getModeForPath(path: FsPath): ZedMode | null | undefined;
    /** A mode or a mode name; unknown names are ignored. */
    setSessionMode(session: ZedSession, mode: ZedMode | string): void;
}

/** The minimum of a jQuery object that `resetEditorDiv` needs. */
export interface ClassedElement {
    attr(name: string): string;
    removeClass(name: string): unknown; // TODO(types): jQuery object, until jQuery goes
}

/** `split`: the split layouts. */
export interface SplitService {
    hook(): void;
    /** Removes all `editor-*` classes and returns the same object. */
    resetEditorDiv<T extends ClassedElement>(element: T): T;
    /** Focuses the next visible editor. */
    switchSplit(): void;
}

/** `preview`: the preview pane. */
export interface PreviewService {
    hook(): void;
    init(): void;
    showPreview(html: string, open?: boolean, themed?: boolean): void;
}

/** `dnd`: drag and drop upload. */
export interface DndService {
    init(): void;
}

/** `handlers`: runs commands on editor events. */
export interface HandlersService {
    hook(): void;
    /**
     * Runs the mode's and the global handlers for `name` (with `session` null,
     * global ones on the active session). Resolves with their results
     * concatenated, or `false` when there is no handler. A debounced call that
     * is superseded never settles.
     */
    runSessionHandler(session: ZedSession | null, name: HandlerName, debounceMs?: number | null): Promise<unknown[] | false>; // TODO(types): depends on the handler
    /** Whether that would run anything for this file, open or not, by its mode. */
    handlesFile(name: HandlerName, path: FsPath): boolean;
    updateHandlerTimeout(name: string, path: FsPath, startTime: number, minTimeout: number): void;
    getHandlerTimeout(name: string, path: FsPath, defaultTimeout: number): number;
}

/** `theme`: editor and window CSS. */
export interface ThemeService {
    hook(): void;
    /** Shows a theme without setting it; `null`: the one that is set. */
    previewEditorTheme(name: string | null): Promise<void>;
    previewWindowTheme(name: string | null): Promise<void>;
}

/** `menu`: the optional menu bar. */
export interface MenuService {
    /** Set while the project picker is open. */
    disabled: boolean;
    hook(): void;
}

/** `db`: the per-project IndexedDB database. */
export interface DbService {
    hook(): void;
    /** `undefined` until `dbavailable`. */
    get(): ZedbDatabase | undefined;
}

/** `webservers`: extension web servers. */
export interface WebServersService {
    hook(): void;
    /** Resolves with the URL; rejects with a reason string where unsupported. */
    startServer(id: string, handler: HttpRequestHandler): Promise<string>;
    stopServer(id: string): Promise<void>;
}

/** `sandboxes`: the named sandboxes and command inputs. */
export interface SandboxesService {
    hook(): void;
    defineInputable(name: InputableName, produce: (session: ZedSession) => unknown): void;
    getInputable(session: ZedSession, name: string): unknown;
    /** Runs a script in a sandbox of the principal that the command belongs to. */
    execCommand(name: string, spec: CommandSpec, session: ZedSession, context?: CommandContext): Promise<unknown>; // TODO(types): depends on the command
    /** The principal whose command returned this object in a list. */
    authorOf(result: object): Principal | undefined;
}

/** `open_ui`: the project picker. */
export interface OpenUiService {
    openInNewWindow: boolean;
    boot(): void;
    showOpenUi(): void;
    close(): void;
    fadeOutBackground(): void;
    fadeInBackground(): void;
    projectList(): void;
    open(title: string, url: string): void;
    firstRun(): Promise<void>;
    /** Asks which public repository on GitHub, and makes a browser project of it. */
    githubRepository(): Promise<void>;
    zedd(): Promise<string | undefined>;
    /** Chrome App only. */
    localChrome(): Promise<{ title: string; url: string } | undefined>;
    zedrem(): Promise<string | undefined>;
}

/** How joining a shared session ended. Texts are the other side's */
export type JoinOutcome =
    /** `url` and `title` open the project */
    | { outcome: "approved"; url: string; title: string; device: string }
    /** The other side shared a private note, which cannot be a project. Nothing of it was kept */
    | { outcome: "private-note" }
    | Exclude<PairingOutcome, { outcome: "approved" }>;

/** `session_projects`: shared sessions as projects. Every method rejects while the preference is off. */
export interface SessionProjects {
    /** Starts joining with a pairing link. Rejects for a bad link, without repeating it */
    pair(link: string, options?: { timeout?: number; onWaiting?: () => void }): Promise<{
        /** Four digits, to be typed on the other device */
        code: string;
        cancel(): void;
        /** Never rejects because of the other side */
        result: Promise<JoinOutcome>;
    }>;
    /** Deletes the key, the offline copy and all that the editor kept about the project */
    forget(url: string): Promise<void>;
}

/** Architect's built-in service. */
export interface HubService {
    on(name: string, listener: (...args: unknown[]) => void): void; // TODO(types): Architect app events
}

/**
 * Every service by name. The plugins `project`, `file`, `action`, `log`,
 * `window_commands` and `version_control` provide none: they only define
 * commands or hooks.
 */
export interface ZedServices {
    hub: HubService;
    eventbus: ZedEventBus;
    ui: UiService;
    command: CommandService;
    editor: EditorService;
    title_bar: TitleBarService;
    symbol: SymbolService;
    config: ConfigService;
    goto: GotoService;
    tree: TreeService;
    state: StateService;
    keys: KeysService;
    complete: CompleteService;
    session_manager: SessionManagerService;
    modes: ModesService;
    split: SplitService;
    preview: PreviewService;
    dnd: DndService;
    handlers: HandlersService;
    theme: ThemeService;
    menu: MenuService;
    db: DbService;
    webservers: WebServersService;
    sandboxes: SandboxesService;
    open_ui: OpenUiService;
    background: BackgroundService;
    history: HistoryService;
    local_store: LocalStoreService;
    sandbox: SandboxService;
    webserver: WebServerService;
    window: WindowService;
    windows: WindowsService;
    configfs: ConfigFsService;
    session_projects: SessionProjects;
    /** Which backend depends on the project URL. */
    fs: FileSystemBackend;
}

export type ServiceName = keyof ZedServices;

/** The application object, `window.zed`. */
export interface ZedApp {
    /** Absent services are `undefined`; code tests e.g. `zed.services.goto`. */
    services: Partial<ZedServices>;
    /** Throws when the service does not exist. */
    getService<K extends ServiceName>(name: K): ZedServices[K];
    on(event: string, listener: (...args: unknown[]) => void): void; // TODO(types): Architect app events
    destroy(): void;
}

/* ------------------------------------------------------------------ plugins */

/**
 * Passed to a plugin as `options`: the entry of the plugin list, so it holds
 * the fs options given by `fs_picker.js` besides Architect's own fields.
 */
export interface PluginOptions {
    packagePath: string;
    [option: string]: unknown;
}

/** Call once. `err` aborts the application. */
export type Register<P extends ServiceName = never> = (
    err?: unknown,
    provided?: Pick<ZedServices, P> & { onDestroy?: () => void }
) => void;

/** The shape of a plugin module's default export. */
export interface ZedPlugin<C extends ServiceName = never, P extends ServiceName = never> {
    (options: PluginOptions, imports: Pick<ZedServices, C>, register: Register<P>): void;
    consumes?: C[];
    provides?: P[];
}
