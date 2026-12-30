/**
 * Makes a fold arrow answer every click (ACE 1.45.2).
 *
 * After its background tokenizer has run, ACE forgets which rows can be folded
 * (`tokenizerUpdateFoldWidgets` empties `session.foldWidgets` from the first
 * row done), but only draws its text again, not its gutter
 * (`Editor.onTokenizerUpdate`). The arrows stay where they are, and ACE's fold
 * handler does nothing for one whose entry is empty. So the entry of the row is
 * found out again here, before that handler reads it.
 */
export function foldArrowsAlwaysAnswer(editor) {
    editor.on("gutterclick", function(event) {
        var session = editor.session;
        var row = event.getDocumentPosition().row;
        // No list without folding rules. An entry is null or missing when it
        // was forgotten; "" means that the row cannot be folded
        if (session.foldWidgets && session.foldWidgets[row] == null) {
            session.foldWidgets[row] = session.getFoldWidget(row);
        }
    }, true);
}
