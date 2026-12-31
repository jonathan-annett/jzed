/**
 * The ACE objects that the services hand out: the types that come with
 * `ace-builds`, and what Zed adds to a document. (ACE itself is a classic
 * script of the page; only its types are imported.)
 */
import type { Ace } from "ace-builds";
import type { FsPath, FileWatcher, LiveText } from "./fs";
import type { Annotation } from "./sandbox";
import type { ZedMode } from "./config";

/** A zero-based cursor position. */
export interface Position {
    row: number;
    column: number;
}

/** A text range; `end` is exclusive. */
export interface Range {
    start: Position;
    end: Position;
}

/**
 * One change of an ACE document. The range is that of the text that was
 * inserted, or of the text before it was removed; `lines` is that text, with
 * one entry for each row it is in: `["", ""]` is a line break.
 */
export type SessionDelta = Pick<Ace.Delta, "action" | "start" | "end" | "lines">;

/**
 * An ACE `EditSession` plus the properties that Zed adds to it. Fields marked
 * "Zed" do not exist in stock ACE.
 */
export interface ZedSession extends Ace.EditSession {
    /** Zed: project path, or a `zed::` name for generated documents. */
    filename: FsPath;
    /** Zed: set by `modes.setSessionMode`. */
    mode: ZedMode;
    /** Zed: holds changes that are not known to be on disk. */
    dirty?: boolean;
    /** Zed: takes no typing, by itself or because the whole project is read only. */
    readOnly?: boolean;
    /** Zed: `readOnly` by itself, for a file of the project: what it goes back to when the project can be changed again. */
    ownReadOnly?: boolean;
    /** Zed: not on disk yet, or deleted there while holding unsaved changes. */
    newFile?: boolean;
    /** Zed: `Date.now()` of the last time it was shown. */
    lastUse?: number;
    /** Zed: generated documents that are never saved. */
    dontPersist?: boolean;
    /** Zed: the content last read from or written to disk. */
    savedValue?: string;
    /** Zed: counts changes, to notice those made during a save. */
    editVersion?: number;
    /** Zed: the pending auto-save. */
    saveTimer?: ReturnType<typeof setTimeout>;
    /** Zed: disk and document differ; nothing is written until the user says which wins. */
    conflict?: boolean;
    /** Zed: the question about that is open. */
    asking?: boolean;
    /** Zed: being renamed or deleted, and read-only for that time. */
    moving?: boolean;
    wasReadOnly?: boolean;
    /** Zed: dropped; must never be written again. */
    discarded?: boolean;
    /** Zed: set while reloading from disk, to suppress change handling. */
    ignoreChange?: boolean;
    /** Zed: the watcher registered for `filename`. */
    watcherFn?: FileWatcher;
    /** Zed: the binding to a shared text. Such a document is never dirty. */
    live?: LiveText;
    /** Zed: inline markers created from annotations. */
    annotations?: { remove(): void }[];
}

/** An ACE `Editor` (one split pane), which shows one of these documents. */
export interface AceEditor extends Ace.Editor {
    session: ZedSession;
    getSession(): ZedSession;
}
