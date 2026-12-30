import * as Y from "yjs";

/**
 * Undo for one shared text. It takes back only what was changed with `origin`,
 * never what came from others. Yjs would end a step by the clock; here a step
 * goes on until `stopCapturing()`. `captures` can leave a change out.
 */
export function undoManager(text: Y.Text, origin: object, captures: (transaction: Y.Transaction) => boolean): Y.UndoManager {
    return new TextUndo(text, {
        trackedOrigins: new Set([origin]), captureTimeout: Infinity, captureTransaction: captures
    });
}

class TextUndo extends Y.UndoManager {
    override undo() {
        this.findCopies(this.undoStack);
        return super.undo();
    }

    override redo() {
        this.findCopies(this.redoStack);
        return super.redo();
    }

    /**
     * What undo puts back is a copy, and the original knows where the copy begins.
     * If somebody has typed into the copy it is in pieces, and Yjs 13.6.33 finds
     * the first only: the rest of the word would stay. So a step is told of all of
     * the copy, which has numbers without a gap, before it is taken back.
     */
    private findCopies(stack: Y.UndoManager["undoStack"]) {
        this.doc.transact((transaction) => {
            // Yjs drops steps that would change nothing, so more than one may be looked at
            for (const step of [...stack].reverse()) {
                let there = step.deletions.clients.size > 0;
                for (let from = step.insertions; from.clients.size;) {
                    const copies = Y.createDeleteSet();
                    Y.iterateDeletedStructs(transaction, from, (part) => {
                        there ||= !part.deleted;
                        if (part instanceof Y.Item && part.redone) {
                            const { client, clock } = part.redone;
                            copies.clients.set(client, [...copies.clients.get(client) ?? [], { clock, len: part.length }]);
                        }
                    });
                    step.insertions = Y.mergeDeleteSets([step.insertions, copies]);
                    from = copies;
                }
                if (there) {
                    return;
                }
            }
        });
    }
}
