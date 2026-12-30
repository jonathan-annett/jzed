/**
 * An open document of a shared session, bound live to its shared text.
 * What is typed here goes to the
 * session at once, and what others type comes into the ACE document as the same
 * small change, not as a new text.
 *
 * Positions. ACE has lines and no line breaks; the shared text has a line break
 * after each, and they need not all be of one kind. `breaks` holds them, so that
 * nothing in a file is changed because it was opened. Where that is not enough
 * (a break that is put together from two changes), the document is compared with
 * the whole text once.
 *
 * Undo. ACE's undo steps are positions, which mean nothing after somebody else's
 * change. So the document gets an undo manager of its own (`session_undo.ts`).
 *
 * Yjs is not loaded from here; the shared text is handed in.
 */
import type { Ace } from "ace-builds";
import type { Text as SharedText, Transaction, YTextEvent } from "yjs";
import type { FsPath, LiveHost, LiveText, Place } from "../../types/fs";
import type { FilesChange, LocalOrigin, TextEdit } from "../session/index.ts";
import { mergeLines } from "./merge.ts";
import { LiveUndo, type MakeUndoManager } from "./session_undo.ts";

/** What is used of the library, which `session_project.ts` loads */
export interface TextTools {
    textEdits(before: string, after: string): TextEdit[];
    wellFormed(text: string): string;
    undoManager: MakeUndoManager;
}

/** What `SessionFs` gives the documents that are bound */
export interface LiveEnvironment extends TextTools {
    /** The shared text of a path. Throws if there is none that can be used */
    text(path: FsPath): SharedText;
    readonly origin: LocalOrigin;
    /** Makes a change of the shared text that is not to be told to the editor as news */
    ours(path: FsPath, change: () => void): void;
    /** False if the project has been deleted: then nothing more may be sent */
    mayChange(): boolean;
    /** Whether another device has answered since the project was opened */
    answered(): boolean;
    /** Puts text of this user that may not have been sent into the recovery store */
    keep(path: FsPath, text: string): void;
    report(trouble: LiveTrouble): void;
    released(): void;
}

export type LiveTrouble =
    /** The file is gone from the session; the document still has its text */
    | { kind: "removed"; path: FsPath; kept: boolean }
    /** It is there again */
    | { kind: "restored"; path: FsPath }
    /** Another text has taken the place of the one this user was typing into */
    | { kind: "replaced"; path: FsPath };

const LINE_BREAK = /\r\n|\r|\n/g;
const plain = (text: string) => text.replace(LINE_BREAK, "\n");
/** How long lines are in ACE's terms, where every line break counts one */
const size = (lines: readonly string[]) => lines.reduce((sum, line) => sum + line.length + 1, -1);
const isHigh = (code: number) => code >= 0xd800 && code < 0xdc00;
const isLow = (code: number) => code >= 0xdc00 && code < 0xe000;

export class LiveDocument implements LiveText {
    state: LiveText["state"] = "removed";
    /** A change of the shared text is being put into the document */
    private incoming = false;
    /** A step is being taken back, or made again */
    private stepping = false;
    /** What the last change that came in has changed here, from the top */
    private changed: { start: Place; end: Place; insert: boolean }[] = [];
    private readonly undo: LiveUndo;
    private readonly document: Ace.Document;
    private text: SharedText | null = null;
    /** The line break after each line but the last */
    private breaks: string[] = [];
    /** The changes of the shared text that this document has made */
    private readonly own = new WeakSet<Transaction>();
    /** Those of them that the user did not ask for */
    private readonly answers = new WeakSet<Transaction>();
    /** What ACE has still to say about the changes that are being received */
    private awaited = 0;
    /** The document differs from the shared text and is made equal in a moment */
    private untidy = false;
    /** This user has typed here. Nothing ever says that it has reached anybody */
    private edited = false;

    constructor(
        readonly path: FsPath, private readonly session: Ace.EditSession,
        private readonly host: LiveHost, private readonly env: LiveEnvironment
    ) {
        this.document = session.getDocument();
        this.undo = new LiveUndo({
            session,
            origin: env.origin,
            mayUndo: () => this.state === "live" && !this.readOnly,
            step: (change, select) => this.step(change, select),
            typed: (transaction) => this.own.has(transaction),
            answered: (transaction) => this.answers.has(transaction)
        }, env.undoManager);
    }

    /** What happens to the document now is no edit to be answered: others did it, or undo */
    get receiving(): boolean {
        return this.incoming || this.stepping;
    }

    get readOnly(): boolean {
        return this.state !== "live" || !this.env.origin.participant.permissions.includes("edit");
    }

    // ---- beginning and end ---------------------------------------------------------

    /**
     * Binds the document, which was made from `base`. `own`: this user has just
     * created the file. Throws if the file is not one that can be bound.
     */
    start(base: string, own = false): void {
        const text = this.env.text(this.path);
        const now = this.whole(text);
        const mine = this.value();
        const past = this.session.getUndoManager();
        this.edited = own;
        this.bind(text);
        this.session.setUndoManager(this.undo as unknown as Ace.UndoManager);
        // Before ACE itself, so that a change made in reaction to a change comes after it
        this.document.on("change", this.onDocument, true);
        this.state = "live";
        if (mine === plain(base) && now === base) {
            // The usual case: nothing to do but to know the line breaks
            this.breaks = now.match(LINE_BREAK) ?? [];
            this.matchLineBreak();
            this.undo.follow(text, past);
        } else if (now === base) {
            // Typed while the file was being written, and a step in `past` already
            this.push();
            this.undo.follow(text, past);
        } else {
            this.undo.follow(text);
            this.receive(() => this.pull());
            if (mine !== plain(base) && !this.combine(mine, plain(base))) {
                this.env.keep(this.path, mine);
                this.env.report({ kind: "replaced", path: this.path });
            }
        }
    }

    /** The document goes, or the session is over: nothing is sent or received from now on */
    release(): void {
        if (this.state !== "ended") {
            this.state = "ended";
            this.bind(null);
            this.document.off("change", this.onDocument);
            this.env.released();
        }
    }

    /** The session is over. The text stays on the screen, to be read and copied */
    end(): void {
        if (this.state !== "ended") {
            this.release();
            this.host.stateChanged();
        }
    }

    private bind(text: SharedText | null) {
        this.text?.unobserve(this.onShared);
        this.undo.follow(null);
        this.text = text;
        text?.observe(this.onShared);
    }

    /** What happened to the files. A text that was removed or replaced is dead: nobody hears of changes to it */
    filesChanged({ added, removed, replaced, renamed }: FilesChange): void {
        const shared = this.path.slice(1);
        if (this.state === "ended") {
            return;
        }
        if (this.state === "live" && renamed?.from === shared && this.move(`/${renamed.to}`)) {
            return;
        }
        if (removed.includes(shared)) {
            this.lose();
        } else if (replaced.includes(shared) || this.state === "removed" && added.includes(shared)) {
            this.rebind();
        }
    }

    /** Whether some of the document may never have been sent */
    private unsent() {
        return this.edited || !this.env.answered();
    }

    private lose() {
        if (this.state !== "live") {
            return;
        }
        this.state = "removed";
        this.bind(null);
        const kept = this.unsent();
        if (kept) {
            this.env.keep(this.path, this.value(this.lineBreak()));
        }
        this.env.report({ kind: "removed", path: this.path, kept });
        this.host.stateChanged();
    }

    private rebind() {
        let text: SharedText;
        try {
            text = this.env.text(this.path);
            this.whole(text);
        } catch {
            this.lose();
            return;
        }
        const mine = this.value();
        const old = this.value(this.lineBreak());
        const back = this.state === "removed";
        const unsent = this.unsent();
        this.bind(text);
        this.undo.follow(text);
        this.state = "live";
        this.receive(() => this.pull());
        if (back) {
            this.env.report({ kind: "restored", path: this.path });
            this.host.stateChanged();
        }
        if (unsent && mine !== this.value()) {
            this.env.keep(this.path, old);
            this.env.report({ kind: "replaced", path: this.path });
        }
        this.edited = false;
    }

    /** The file has another name now. False if it is one that is not opened */
    private move(to: FsPath): boolean {
        let theirs: string;
        try {
            theirs = this.whole(this.env.text(to));
        } catch {
            return false;
        }
        const unsent = this.unsent() && plain(theirs) !== this.value();
        if (unsent) {
            this.env.keep(to, this.value(this.lineBreak()));
            this.env.report({ kind: "replaced", path: to });
        }
        this.release();
        this.host.moved(to);
        return true;
    }

    /** Whether what the file has is on the screen */
    shows(path: FsPath): boolean {
        return this.state === "live" && path === this.path;
    }

    // ---- the texts -----------------------------------------------------------------

    private value(lineBreak = "\n"): string {
        return this.document.getAllLines().join(lineBreak);
    }

    /** The break that a new line gets: the one of the first line, as in the rest of the file */
    private lineBreak(): string {
        return this.breaks[0] ?? this.document.getNewLineCharacter();
    }

    /** The text, if it has nothing else in it: an embedded object counts as a character, but is not in the string */
    private whole(text: SharedText): string {
        const value = text.toString();
        if (value.length !== text.length) {
            throw new Error("This entry of the session has more than text in it");
        }
        return value;
    }

    /**
     * So that ACE gives out the text with the line breaks that the file has. It
     * would otherwise look for them again whenever the text has one line only.
     */
    private matchLineBreak() {
        const [first] = this.breaks;
        if (first !== undefined && first !== "\r") {
            this.document.setNewLineMode(first === "\n" ? "unix" : "windows");
        }
    }

    private replaceBreaks(row: number, remove: number, added: string[]) {
        if (remove || added.length) {
            this.breaks = [...this.breaks.slice(0, row), ...added, ...this.breaks.slice(row + remove)];
        }
    }

    // ---- from here to the others -------------------------------------------------------

    private readonly onDocument = (delta: Ace.Delta): void => {
        if (this.incoming) {
            this.awaited -= size(delta.lines);
            return;
        }
        if (this.state !== "live") {
            return;
        }
        if (!this.env.mayChange()) {
            this.end();
            return;
        }
        if (this.readOnly) {
            // Not by typing, which is off, but by a command or an extension
            this.tidySoon();
            return;
        }
        this.edited = true;
        this.undo.beforeEdit();
        const { start, end, lines } = delta;
        const insert = delta.action === "insert";
        const at = this.offset(start);
        const rows = lines.length - 1;
        const between = insert ? Array<string>(rows).fill(this.lineBreak()) : this.breaks.slice(start.row, end.row);
        this.replaceBreaks(start.row, insert ? 0 : rows, insert ? between : []);
        const changed = lines.map((line, i) => line + (between[i] ?? "")).join("");

        // Half a character cannot be sent, and Yjs would break the other half. So a
        // character that is cut goes as a whole, with a mark in its place
        const next = insert ? end : start;
        const before = this.document.getLine(start.row).charCodeAt(start.column - 1);
        const after = this.document.getLine(next.row).charCodeAt(next.column);
        const cutBefore = isHigh(before) && isLow(insert ? after : changed.charCodeAt(0));
        const cutAfter = isLow(after) && isHigh(insert ? before : changed.charCodeAt(changed.length - 1));
        const text = insert ? this.env.wellFormed(changed) : "";
        this.send(() => this.write({
            at: at - Number(cutBefore),
            remove: Number(cutBefore) + (insert ? 0 : changed.length) + Number(cutAfter),
            insert: (cutBefore ? "\ufffd" : "") + text + (cutAfter ? "\ufffd" : "")
        }));
        if (cutBefore || cutAfter || insert && text !== changed ||
            // Only in a file with mixed breaks: two of them may have become one
            this.breaks.includes("\r") && this.breaks.includes("\n")) {
            this.tidySoon();
        }
    };

    private write({ at, remove, insert }: TextEdit) {
        if (remove) {
            this.text!.delete(at, remove);
        }
        if (insert) {
            this.text!.insert(at, insert);
        }
    }

    /** All that `change` does goes to the others as one */
    private send(change: () => void, answer = false) {
        this.env.ours(this.path, () => this.text!.doc!.transact((transaction) => {
            this.own.add(transaction);
            if (answer) {
                this.answers.add(transaction);
            }
            change();
        }, this.env.origin));
    }

    /** Makes the shared text equal to the document */
    private push(answer = false) {
        const lineBreak = this.lineBreak();
        const text = this.value(lineBreak);
        const wanted = this.env.wellFormed(text);
        const edits = this.env.textEdits(this.text!.toString(), wanted);
        this.breaks = Array<string>(this.document.getLength() - 1).fill(lineBreak);
        this.edited = true;
        this.send(() => edits.reverse().forEach((edit) => this.write(edit)), answer);
        if (wanted !== text) {
            this.tidySoon();
        }
    }

    /**
     * Makes the document this text, as an edit of this user, but by changing only
     * what differs: a whole new text would take away what others are typing.
     */
    setText(text: string): void {
        const edits = this.env.textEdits(this.value(), plain(text));
        // A step of its own, whatever was typed a moment before or comes next
        this.session.markUndoGroup();
        if (this.state === "live") {
            this.send(() => this.edit(edits));
        } else {
            this.edit(edits);
        }
        this.session.markUndoGroup();
    }

    /**
     * Puts in a text that this user made from `base`, which may no longer be what
     * the file has. False, with nothing changed, if the two cannot be combined
     * without guessing.
     */
    combine(text: string, base: string | undefined): boolean {
        const mine = plain(text);
        const theirs = this.value();
        if (mine === theirs) {
            return true;
        }
        if (base === undefined) {
            return false;
        }
        const from = plain(base);
        if (from === theirs) {
            this.setText(mine);
            return true;
        }
        const change = mergeLines(from, mine, theirs);
        if (change === "conflict") {
            return false;
        }
        const lines = mine.split("\n");
        if (change) {
            lines.splice(change.start, change.remove, ...change.lines);
        }
        this.setText(lines.join("\n"));
        return true;
    }

    // ---- from the others to here -------------------------------------------------------

    private readonly onShared = (event: YTextEvent, transaction: Transaction): void => {
        // Not by the origin: that of a file written by a command or an extension is the same
        if (!this.own.has(transaction)) {
            this.receive(() => {
                if (!this.follow(event)) {
                    this.pull();
                }
            }, this.undo.isStep(transaction));
        }
    };

    /** `step`: it is undo or redo that changes the shared text */
    private receive(change: () => void, step = false) {
        const { mergeUndoDeltas, prevOp, curOp } = this.session;
        this.incoming = true;
        this.awaited = 0;
        this.changed = [];
        try {
            this.whole(this.text!);
            if (step) {
                // The editor goes to the change, as it does for any undo
                change();
            } else {
                this.undo.changedByOthers();
                this.keepView(change);
            }
            this.matchLineBreak();
        } catch (error) {
            // It would be taken for a damaged message, and the two texts would go apart unseen
            console.error("Could not show a change of a shared file", error);
            this.incoming = false;
            this.lose();
            return;
        } finally {
            this.incoming = false;
            // ACE takes it for an edit, and would join the next one to the step before it
            this.session.mergeUndoDeltas = mergeUndoDeltas;
            if (!curOp && this.session.curOp) {
                // And for something done between two letters, which would then be two steps
                this.session.endOperation();
                this.session.prevOp = prevOp;
            }
        }
        if (this.awaited !== 0) {
            // Something in the editor changed the document in reaction. That is an edit
            // made here, but not by the user: no step
            this.undo.changedByOthers();
            this.push(true);
        }
        if (!step) {
            this.host.received();
        }
    }

    // ---- undo ----------------------------------------------------------------------------

    /**
     * Runs a step of undo or redo. Others have to hear of it as of any edit, and the
     * file is saved again; but it is not answered like typing, or a handler that
     * changes the text would take undo back.
     */
    private step(change: () => boolean, select: boolean) {
        if (!this.env.mayChange()) {
            this.end();
            return;
        }
        this.changed = [];
        let done = false;
        this.stepping = true;
        try {
            this.env.ours(this.path, () => void (done = change()));
        } finally {
            this.stepping = false;
        }
        if (!done) {
            return;
        }
        if (select && this.changed.length) {
            // As ACE does: what has come back is selected; otherwise the cursor goes to the place
            const back = this.changed.filter(({ insert }) => insert);
            const { start } = back[0] ?? this.changed[0]!;
            this.session.selection.setRange({ start, end: back.at(-1)?.end ?? start } as Ace.Range);
        }
        this.edited = true;
        this.host.received();
    }

    /** Makes the same changes in the document. False if that would not give the same text */
    private follow({ delta }: YTextEvent): boolean {
        let index = 0;
        for (const { retain, insert, delete: remove } of delta) {
            if (retain) {
                index += retain;
            } else if (typeof insert === "string") {
                if (!this.insertAt(index, insert)) {
                    return false;
                }
                index += insert.length;
            } else if (!remove || !this.removeAt(index, remove)) {
                return false;
            }
        }
        return true;
    }

    /** The position in the shared text of a place in the document */
    offset({ row, column }: Place): number {
        let at = column;
        for (let above = 0; above < row; above++) {
            at += this.document.getLine(above).length + this.breaks[above]!.length;
        }
        return at;
    }

    /** The place of a position in the shared text, or null if that is inside a line break */
    place(index: number): Place | null {
        for (let row = 0; row < this.document.getLength(); row++) {
            const { length } = this.document.getLine(row);
            if (index <= length) {
                return { row, column: index };
            }
            index -= length + (this.breaks[row]?.length ?? 0);
            if (index < 0) {
                return null;
            }
        }
        return null;
    }

    /** Whether the line break before `from` becomes one with that after `to`, or with the text put between them */
    private joins(from: Place, to: Place, text: string): boolean {
        const before = from.column ? "" : this.breaks[from.row - 1] ?? "";
        const after = to.column < this.document.getLine(to.row).length ? "" : this.breaks[to.row] ?? "";
        return /\r\|\n/.test(`${before}|${text || after}`) || /\r\|\n/.test(`${text}|${after}`);
    }

    private insertAt(index: number, text: string): boolean {
        const at = this.place(index);
        if (!at || this.joins(at, at, text)) {
            return false;
        }
        this.replaceBreaks(at.row, 0, text.match(LINE_BREAK) ?? []);
        this.changed.push({ start: at, end: this.putIn(at, text), insert: true });
        return true;
    }

    private removeAt(index: number, count: number): boolean {
        const start = this.place(index);
        const end = this.place(index + count);
        if (!start || !end || this.joins(start, end, "")) {
            return false;
        }
        this.replaceBreaks(start.row, end.row - start.row, []);
        this.takeOut(start, end);
        this.changed.push({ start, end: start, insert: false });
        return true;
    }

    /** Returns where the text ends */
    private putIn(at: Place, text: string): Place {
        const { selection } = this.session;
        const range = selection.isEmpty() || selection.inMultiSelectMode ? null : selection.getRange();
        const backwards = selection.isBackwards();
        this.awaited += plain(text).length;
        const end = this.document.insert(at, text);
        // ACE would take text that comes at the end of a selection into it, and
        // the next key pressed here would delete it
        if (range && this.incoming && range.end.row === at.row && range.end.column === at.column) {
            selection.setRange(range, backwards);
        }
        return end;
    }

    private takeOut(start: Place, end: Place) {
        this.awaited += size(this.document.getLinesForRange({ start, end } as Ace.Range));
        this.document.remove({ start, end } as Ace.Range);
    }

    /** Makes the document equal to the shared text, changing only what differs */
    private pull() {
        const text = this.whole(this.text!);
        this.breaks = text.match(LINE_BREAK) ?? [];
        const edits = this.env.textEdits(this.value(), plain(text));
        this.edit(edits);
        let moved = 0;
        this.changed = edits.map(({ at, remove, insert }) => {
            const start = at + moved;
            moved += insert.length - remove;
            return { start: this.placeInValue(start), end: this.placeInValue(start + insert.length), insert: insert !== "" };
        });
    }

    /** The place of a position in `value()` */
    private placeInValue(index: number): Place {
        let row = 0;
        for (let { length } = this.document.getLine(row); index > length; { length } = this.document.getLine(row)) {
            index -= length + 1;
            row++;
        }
        return { row, column: index };
    }

    /** Edits of the document as `value()` has it */
    private edit(edits: TextEdit[]) {
        // From the end, so that the positions before stay right
        for (const { at, remove, insert } of [...edits].reverse()) {
            const start = this.placeInValue(at);
            if (remove) {
                this.takeOut(start, this.placeInValue(at + remove));
            }
            if (insert) {
                this.putIn(start, insert);
            }
        }
    }

    /** After the command that is running, which may not be done with the document */
    private tidySoon() {
        if (!this.untidy) {
            this.untidy = true;
            queueMicrotask(() => {
                this.untidy = false;
                if (this.state === "live" && this.value() !== plain(this.text!.toString())) {
                    this.receive(() => this.pull());
                }
            });
        }
    }

    /**
     * Keeps the line that the user is at where it is on the screen: that of the
     * cursor if it is in view, otherwise the first one shown.
     */
    private keepView(change: () => void) {
        const view = this.host.view();
        if (!view?.lineHeight) {
            change();
            return;
        }
        const top = this.session.getScrollTop();
        const cursor = this.session.selection.getCursor();
        const height = this.session.documentToScreenRow(cursor.row, cursor.column) * view.lineHeight - top;
        const { row, column } = height > -view.lineHeight && height < view.height ? cursor :
            this.session.screenToDocumentPosition(Math.max(0, Math.floor(top / view.lineHeight)), 0);
        const before = this.session.documentToScreenRow(row, column);
        const anchor = this.document.createAnchor(row, column);
        try {
            change();
        } finally {
            anchor.detach();
        }
        const moved = this.session.documentToScreenRow(anchor.row, anchor.column) - before;
        if (moved) {
            this.session.setScrollTop(Math.max(Math.min(top, 0), top + moved * view.lineHeight));
        }
    }
}
