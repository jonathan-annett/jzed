/**
 * The application event bus (the `eventbus` service, an emitter from
 * `app/js/lib/events.js`).
 *
 * Semantics:
 * - `emit` is synchronous; listeners run in registration order. An exception
 *   is logged and rethrown to the emitter, and later listeners do not run.
 * - `declare(name)` RESETS the listener list of that event. It is called once
 *   during plugin setup; listeners added before it would be lost.
 * - The bus is unchecked: undeclared names work.
 * - `removeListener` does not remove a listener added with `once`.
 *
 * Only events of this bus are listed. ACE editor and session events, the
 * Architect app events (`service`, `ready`, `error`) and DOM events are not.
 */
import type { AceEditor, SessionDelta, ZedSession } from "./ace";
import type { FsPath } from "./fs";
import type { ConfigService, EditorService, ModesService, StateService } from "./services";
import type { ZedbDatabase } from "./services";
import type { ZedMode } from "./config";

/** `"1"`, `"2-0"` to `"2-2"`, `"3"`, or `"preview-0"` to `"preview-2"`. */
export type SplitType = "1" | "3" | `2-${number}` | `preview-${number}`;

/** Event name to listener arguments. */
export interface ZedEventMap {
    /** Emitted: `session_manager` once file list, state and config are all in. NEVER LISTENED. */
    inited: [];
    /** Emitted: `config` after every (re)load. */
    configchanged: [config: ConfigService];
    /** NEVER EMITTED. `config` listens and reloads. */
    configneedsreloading: [];
    /** Emitted: `goto.fetchFileList`. */
    loadedfilelist: [];
    /** Emitted: `goto` after a selection in Navigate:Goto. NEVER LISTENED. */
    goto: [phrase: string];
    /** Emitted: `db` when the database is open. `undefined` while recreating after a schema change. */
    dbavailable: [db: ZedbDatabase | undefined];
    /** Emitted: `state.load`. */
    stateloaded: [state: StateService];
    /** Emitted: `editor.init`. */
    editorloaded: [editor: EditorService];
    /** Emitted: `editor`, on every ACE selection change. */
    selectionchanged: [edit: AceEditor];
    /** Emitted: `editor`, on click. `event` is the ACE mouse event. */
    sessionclicked: [edit: AceEditor, session: ZedSession, event: unknown]; // TODO(types): ACE MouseEvent
    /** Emitted: `editor.switchSession`. */
    switchsession: [edit: AceEditor, session: ZedSession, previous: ZedSession];
    /**
     * Emitted: `session_manager` (opening a generated document; after the
     * first save of a new file; rename, copy and backup files) and
     * `zed/fs.writeFile` (every write, without a session).
     */
    newfilecreated: [path: FsPath, session?: ZedSession];
    /**
     * Emitted: `session_manager` (a saved document's file was deleted; delete,
     * rename, and a replaced open document), `version_control`, and
     * `zed/session.deleteSession`. Editors showing the path switch away.
     */
    filedeleted: [path: FsPath];
    /**
     * Emitted: `session_manager` (a watched file differs from what was last read
     * or written) and `dnd` (a dropped file was written).
     */
    filechanged: [path: FsPath];
    /** Emitted: `session_manager.go` after loading an existing file. NEVER LISTENED. */
    newsession: [session: ZedSession];
    /** Emitted: `session_manager` on each document change. */
    sessionchanged: [session: ZedSession, delta: SessionDelta];
    /**
     * Emitted: `session_manager` when a change that others made has been put into
     * a shared document. For what shows or examines the text; nothing may change
     * it because of this event, or two editors would answer each other.
     */
    sessionupdated: [session: ZedSession];
    /**
     * Emitted: `session_manager.saveSession` before writing. For a shared
     * document only when the user saves (File:Save).
     */
    sessionbeforesave: [session: ZedSession];
    /** Emitted: `session_manager` after a successful write; for a shared document also after a pause in its changes. */
    sessionsaved: [session: ZedSession];
    /** Emitted: `session_manager` when the sessions of the last visit are open. */
    allsessionsloaded: [];
    /** Emitted: `modes` after a configuration change. */
    modesloaded: [modes: ModesService];
    /** Emitted: `modes.setSessionMode`. */
    modeset: [session: ZedSession, mode: ZedMode];
    /** Emitted: `modes` after declaring mode commands. */
    commandsloaded: [];
    /** Emitted: `command` after redefining configuration commands. */
    configcommandsreset: [config: ConfigService];
    /** Emitted: `command` for commands run from the prompt. NEVER LISTENED. */
    executedcommand: [command: string];
    /** Emitted: `split`, `editor` (focus) and `title_bar`. */
    splitswitched: [edit: AceEditor];
    /** Emitted: `split` and `preview`. */
    splitchange: [type: SplitType];
    /** Emitted: `complete` when the popup is opened. NEVER LISTENED. */
    complete: [edit: AceEditor];
    /** Emitted: `preview`, debounced, while the preview pane is open. */
    preview: [session: ZedSession];
    /** Emitted: `project` (Project:Rename). */
    projecttitlechanged: [];
    /** Emitted by `session_manager`, `file`, `handlers`, `version_control`, `zed/session.flashMessage`. */
    sessionactivitystarted: [session: ZedSession, description: string];
    /** Same emitters. */
    sessionactivitycompleted: [session: ZedSession];
    /** Emitted by `session_manager`, `editor`, `file`, `handlers`, `version_control`. `error` is shown as text. */
    sessionactivityfailed: [session: ZedSession, error: string];
    /** Emitted: `tree` (Navigate:File Tree). NEVER LISTENED. */
    tree: [];
    /** Declared by `tree`. NEVER EMITTED, NEVER LISTENED. */
    commandtree: [];
    /** Emitted: `open_ui.open` in the same window. Listened by `boot.js` in the picker only. */
    urlchanged: [];
    /** Emitted: `window.close()` when a close handler is set. */
    windowclose: [];
}

export type ZedEventName = keyof ZedEventMap;
export type ZedListener<K extends ZedEventName> = (...args: ZedEventMap[K]) => void;

/** The `eventbus` service. */
export interface ZedEventBus {
    declare(name: ZedEventName): void;
    on<K extends ZedEventName>(name: K, listener: ZedListener<K>): this;
    addListener<K extends ZedEventName>(name: K, listener: ZedListener<K>): this;
    once<K extends ZedEventName>(name: K, listener: ZedListener<K>): this;
    removeListener<K extends ZedEventName>(name: K, listener: ZedListener<K>): this;
    removeAllListeners(name?: ZedEventName): this;
    /** Returns true when there was at least one listener. */
    emit<K extends ZedEventName>(name: K, ...args: ZedEventMap[K]): boolean;
    listeners<K extends ZedEventName>(name: K): ZedListener<K>[] | undefined;
    setMaxListeners(count: number): void;
}
