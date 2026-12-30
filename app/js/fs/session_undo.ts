/**
 * Undo in a document that is bound to a shared text: ACE's undo manager on the
 * outside, the one of Yjs inside. Each user takes back only what was changed in
 * this editor. The text of others is never touched, and their changes are no steps.
 *
 * Where a step ends is ACE's to say, by `mergeUndoDeltas` of the session, which it
 * also passes to its own manager. That comes too late here: the change is in the
 * shared text before ACE hears of it. So the document asks with `beforeEdit`.
 *
 * Steps from before a new file was shared are in ACE's manager. They are positions
 * in the text as it was then, so they are good only until somebody else changes it.
 */
import type { Ace } from "ace-builds";
import type { Text as SharedText, Transaction, UndoManager } from "yjs";

export interface UndoHost {
    readonly session: Ace.EditSession;
    /** The origin of what is changed here */
    readonly origin: object;
    /** False if the text on the screen cannot be edited */
    mayUndo(): boolean;
    /** Runs a change of the shared text that takes a step back, or makes it again. It says whether it did */
    step(change: () => boolean, select: boolean): void;
    /** Whether the bound document made this change, rather than a write to the file */
    typed(transaction: Transaction): boolean;
    /** The editor made it in answer to a change that is not this user's */
    answered(transaction: Transaction): boolean;
}

export type MakeUndoManager = (text: SharedText, origin: object, captures: (transaction: Transaction) => boolean) => UndoManager;

/** What ACE's manager has besides its methods, which nothing outside it reads */
type Fields = "lastDeltas" | "mark" | "selections";

export class LiveUndo implements Omit<Ace.UndoManager, Fields> {
    private manager: UndoManager | null = null;
    private past: Ace.UndoManager | null = null;
    /** The step before is typing, or a command, and not a write to the file */
    private typing = false;

    constructor(private readonly host: UndoHost, private readonly make: MakeUndoManager) {}

    // ---- for the bound document -------------------------------------------------------

    /** Another text, with an empty history but for `past`: steps that lead to the text as it is now */
    follow(text: SharedText | null, past: Ace.UndoManager | null = null): void {
        this.manager?.destroy();
        this.manager = text && this.make(text, this.host.origin, (transaction) => this.captures(text, transaction));
        this.past = past;
    }

    /** The document is about to put an edit into the shared text */
    beforeEdit(): void {
        if (this.host.session.mergeUndoDeltas === false) {
            this.startNewGroup();
        }
    }

    /** The text is no longer what the steps in `past` left */
    changedByOthers(): void {
        this.past = null;
    }

    isStep(transaction: Transaction): boolean {
        return this.manager !== null && transaction.origin === this.manager;
    }

    private captures(text: SharedText, transaction: Transaction): boolean {
        if (this.isStep(transaction)) {
            return true;
        }
        // Yjs asks about every change of the session
        if (transaction.origin !== this.host.origin || !transaction.changed.has(text as never) || this.host.answered(transaction)) {
            return false;
        }
        const typed = this.host.typed(transaction);
        if (!typed || !this.typing) {
            this.startNewGroup();
        }
        this.typing = typed;
        return true;
    }

    // ---- ACE's interface ------------------------------------------------------------

    undo(_session?: Ace.EditSession, dontSelect = false): void {
        const { manager } = this;
        if (!manager || !this.canUndo()) {
            return;
        }
        this.host.step(() => {
            const { past } = this;
            if (manager.canUndo() || !past) {
                return manager.undo() !== null;
            }
            // As if Yjs did it, so that Yjs can make it again
            manager.undoing = true;
            try {
                manager.doc.transact(() => past.undo(this.host.session, dontSelect), manager);
            } finally {
                manager.undoing = false;
            }
            return true;
        }, !dontSelect);
    }

    redo(_session?: Ace.EditSession, dontSelect = false): void {
        const { manager } = this;
        if (!manager || !this.canRedo()) {
            return;
        }
        this.host.step(() => manager.redo() !== null, !dontSelect);
    }

    canUndo(): boolean {
        return this.host.mayUndo() && (!!this.manager?.canUndo() || !!this.past?.canUndo());
    }

    canRedo(): boolean {
        return this.host.mayUndo() && !!this.manager?.canRedo();
    }

    hasUndo = () => this.canUndo();
    hasRedo = () => this.canRedo();

    /** The next change begins a step */
    startNewGroup(): number {
        this.manager?.stopCapturing();
        return this.getRevision();
    }

    reset(): void {
        this.manager?.clear();
        this.past = null;
    }

    /** How many steps there are to take back */
    getRevision(): number {
        return this.manager?.undoStack.length ?? 0;
    }

    /** A shared document is never unsaved */
    isAtBookmark(): boolean {
        return true;
    }

    isClean = () => true;
    bookmark(): void {}
    markClean = () => {};

    // Nothing to do: Yjs has seen the change, and the selection is taken from what undo changes
    add(): void {}
    addSession(): void {}
    addSelection(): void {}

    // Steps as positions do not exist here, and are neither given out, nor taken, nor stored
    markIgnored(): void {}
    getSelection(): never {
        return undefined as never;
    }
    getDeltas(): Ace.Delta[] {
        return [];
    }
    getChangedRanges(): void {}
    getChangedLines(): void {}
    toJSON(): object {
        return {};
    }
    fromJSON(): void {}
}
