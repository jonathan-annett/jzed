// Monkey patch vim mode
var vimKeyBindings = ace.require("ace/keyboard/vim");

function patchVimKeys() {
    var vimKeys = vimKeyBindings.handler.defaultKeymap;
    for(var i = 0; i < vimKeys.length; i++) {
        var key = vimKeys[i];
        if(key.keys.indexOf("<C-") === 0 || (key.type == "keyToKey" && key.toKeys.indexOf("<C-") === 0)) {
            vimKeys.splice(i, 1);
            i--;
        }
    }
}
patchVimKeys();

/**
 * Typing in insert mode is undone word by word, as without vim. ACE 1.45.2
 * makes every character a step of its own: it wraps each key in an operation
 * named "vim" and puts back the one before it if nothing was changed, but in
 * the editor only and not in the document, where it looks by now.
 */
export function undoTypingByWord(edit) {
    edit.on("beforeEndOperation", function() {
        var operation = edit.curOp;
        if (operation && operation.command.name === "vim" && !operation.docChanged && !operation.selectionChanged) {
            edit.session.prevOp = edit.prevOp;
        }
    });
}
