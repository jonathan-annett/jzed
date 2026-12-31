import type { ZedSession } from "../../../types/ace";
import type { InputableName } from "../../../types/config";
import type { ZedSessionModule } from "../../../types/sandbox";
import { setFindings } from "../../lib/findings.ts";
import { allow, method, Refused, type ApiMethod, type HostModule } from "../api.ts";
import { documentRefusal } from "../policy.ts";
import type { Principal } from "../principal.ts";
import { inConfigProject, runForExtension } from "../run_command.ts";
import { anything, index, number, optional, path, position, range, record, sessionPath, text } from "../validate.ts";

interface Point {
    row: number;
    column: number;
}

/** A classic script of the page */
const ace = (globalThis as unknown as {
    ace: { require(name: "ace/range"): { Range: { fromPoints(start: Point, end: Point): { start: Point; end: Point } } } }
}).ace;

const toRange = (start: Point, end: Point) => ace.require("ace/range").Range.fromPoints(start, end);

/** The document that a call is about, if the caller may read (or change) it */
function getSession(caller: Principal, name: string | undefined, write: boolean): ZedSession {
    const session = name === undefined ? zed.getService("editor").getActiveSession() :
        zed.getService("session_manager").getSession(name);
    if (!session) {
        throw new Error("Could not get session: " + name);
    }
    allow(documentRefusal(caller, session.filename, write, inConfigProject()));
    // A project that the user has made read only: its documents take no change from anybody
    const readOnly = write && session.readOnly && !session.dontPersist ? zed.getService("fs").refuses?.edit : undefined;
    if (readOnly) {
        throw new Refused(readOnly);
    }
    return session;
}

function reader(input: InputableName): ApiMethod {
    return method([sessionPath], (caller, name) =>
        zed.getService("sandboxes").getInputable(getSession(caller, name, false), input));
}

/** Changes the text of a document. The cursor moves as it does for any edit. */
function edit(session: ZedSession, change: () => void, keepCursor: boolean): void {
    const cursor = session.selection.getCursor();
    change();
    if (keepCursor) {
        session.selection.clearSelection();
        session.selection.moveCursorToPosition(cursor);
    }
}

let flashTimer: ReturnType<typeof setTimeout> | undefined;

export default {
    getAllLines: reader("lines"),
    getCursorIndex: reader("cursorIndex"),
    getCursorPosition: reader("cursor"),
    getCursorPositions: reader("cursors"),
    getScrollPosition: reader("scrollPosition"),
    getSelectionRange: reader("selectionRange"),
    getSelectionText: reader("selectionText"),
    getText: reader("text"),
    isInsertingSnippet: reader("isInsertingSnippet"),
    // The rights are checked by runForExtension
    callCommand: method([sessionPath, text(500), optional(record)], (caller, name, command, info) => {
        const session = name === undefined ? zed.getService("editor").getActiveSession() :
            zed.getService("session_manager").getSession(name);
        if (!session) {
            throw new Error("Could not get session: " + name);
        }
        return runForExtension(caller, command, info, session);
    }),
    goto: method([path], async (caller, name) => {
        // "/file:locator", and "zed::document|write"
        for (const target of name.startsWith("zed::") ? [name] : [name.split(":")[0]!, name]) {
            const absolute = /^(\/|zed::)/.test(target) ? target : "/" + target;
            allow(documentRefusal(caller, absolute, false, inConfigProject()));
        }
        const active = zed.getService("editor").getActiveEditor();
        await zed.getService("session_manager").go(name, active, active.getSession());
    }),
    deleteSession: method([path], async (caller, name) => {
        const sessions = zed.getService("session_manager").getSessions();
        const session = Object.hasOwn(sessions, name) ? sessions[name] : undefined;
        if (session) {
            allow(documentRefusal(caller, name, true, inConfigProject()));
            if (zed.getService("session_manager").hasUnsavedChanges(session)) {
                throw new Refused("There are unsaved changes in " + name);
            }
            session.live?.release();
        }
        delete sessions[name];
        zed.getService("eventbus").emit("filedeleted", name);
    }),
    setAnnotations: method([sessionPath, anything], async (caller, name, annotations) => {
        setFindings(getSession(caller, name, false), "extensions", annotations);
    }),
    // Don't use setText unless you are really changing the entire contents
    // of the document, because it interacts poorly with the selection,
    // cursor position, undo history, etc.
    setText: method([sessionPath, text()], async (caller, name, content) => {
        const session = getSession(caller, name, true);
        if (session.live) {
            // Only what differs, or it would take away what others are typing.
            // The cursor and what is on the screen then stay by themselves
            session.live.setText(content);
            return;
        }
        const top = session.getScrollTop();
        const left = session.getScrollLeft();
        const lines = session.getLength();
        const all = toRange({ row: 0, column: 0 }, { row: lines, column: session.getLine(lines - 1).length });
        edit(session, () => session.replace(all, content), true);
        session.setScrollTop(top);
        session.setScrollLeft(left);
    }),
    insertAtCursor: method([sessionPath, text()], async (caller, name, content) => {
        const session = getSession(caller, name, true);
        session.insert(session.selection.getCursor(), content);
    }),
    insert: method([sessionPath, position, text()], async (caller, name, at, content) => {
        getSession(caller, name, true).insert(at, content);
    }),
    append: method([sessionPath, text()], async (caller, name, content) => {
        const session = getSession(caller, name, true);
        session.insert({ row: session.getLength(), column: 0 }, content);
    }),
    getPreceedingIdentifier: method([sessionPath], (caller, name) => {
        const session = getSession(caller, name, false);
        const { row, column } = session.selection.getCursor();
        return /[a-zA-Z_0-9$-]*$/.exec(session.getDocument().getLine(row).slice(0, column))![0];
    }),
    removeInLine: method([sessionPath, index, index, index], async (caller, name, row, start, end) => {
        getSession(caller, name, true).getDocument().removeInLine(row, start, end);
    }),
    removeLines: method([sessionPath, index, index], async (caller, name, first, last) => {
        const session = getSession(caller, name, true);
        const count = session.getLength();
        // ACE itself would bring rows that are not there into the document,
        // and remove its last line. Extensions have always got this:
        if (first > last || first >= count) {
            return;
        }
        if (last < count) {
            session.getDocument().removeFullLines(first, last);
        } else {
            session.replace(toRange({ row: first, column: 0 }, { row: count, column: 0 }), "");
        }
    }),
    getTextRange: method([sessionPath, position, position], (caller, name, start, end) =>
        getSession(caller, name, false).getTextRange(toRange(start, end))),
    setCursorIndex: method([sessionPath, index], async (caller, name, offset) => {
        const session = getSession(caller, name, false);
        const lines = session.getValue().slice(0, offset).split("\n");
        session.selection.clearSelection();
        session.selection.moveCursorToPosition({ row: lines.length - 1, column: lines.at(-1)!.length });
    }),
    setCursorPosition: method([sessionPath, position], async (caller, name, at) => {
        const session = getSession(caller, name, false);
        session.selection.clearSelection();
        session.selection.moveCursorToPosition(at);
    }),
    setScrollPosition: method([sessionPath, record], async (caller, name, { scrollTop, scrollLeft }) => {
        const session = getSession(caller, name, false);
        session.setScrollTop(number()(scrollTop));
        session.setScrollLeft(number()(scrollLeft));
    }),
    replaceRange: method([sessionPath, range, text()], async (caller, name, { start, end }, content) => {
        const session = getSession(caller, name, true);
        edit(session, () => session.replace(toRange(start, end), content), true);
    }),
    getModeName: method([sessionPath], (caller, name) => getSession(caller, name, false).mode.language),
    flashMessage: method([sessionPath, text(1000), number(0, 60_000)], async (caller, name, message, length) => {
        clearTimeout(flashTimer);
        const session = getSession(caller, name, false);
        zed.getService("eventbus").emit("sessionactivitystarted", session, message);
        flashTimer = setTimeout(() => {
            zed.getService("eventbus").emit("sessionactivitycompleted", session);
        }, length);
    })
} satisfies HostModule<ZedSessionModule>;
