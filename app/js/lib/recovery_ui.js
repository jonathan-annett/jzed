/**
 * Offers the unsaved text kept from an earlier time (see fs/recovery.ts). A
 * copy is removed when its file already holds the text, when the user says so,
 * or once it has been put back into the editor.
 */
function ask(copy) {
    return new Promise(function(resolve) {
        var box = document.createElement("div");
        box.id = "recovery-dialog";
        box.setAttribute("role", "dialog");
        var text = document.createElement("p");
        text.textContent = "Unsaved changes to " + copy.path + " from " +
            new Date(copy.savedAt).toLocaleString() + " were kept in this browser.";
        box.appendChild(text);
        [["Restore", "restore"], ["Discard", "discard"], ["Not now", "later"]].forEach(function(choice) {
            var button = document.createElement("button");
            button.type = "button";
            button.textContent = choice[0];
            // Only a click answers: no key pressed while typing may discard
            button.addEventListener("click", function() {
                box.remove();
                resolve(choice[1]);
            });
            box.appendChild(button);
        });
        document.body.appendChild(box);
    });
}

/** `restore(copy)` puts the text back; one question at a time */
export function offerRecovery(fs, restore) {
    var store = fs.recovery;

    function offer(copy) {
        return fs.readFile(copy.path).then(function(text) {
            return text === copy.text;
        }, function() {
            // Missing or unreadable: the copy is all there is
            return false;
        }).then(function(written) {
            if (written) {
                return store.discard(copy);
            }
            return ask(copy).then(function(choice) {
                if (choice === "discard") {
                    return store.discard(copy);
                }
                if (choice === "restore") {
                    // It is kept until the text is safely in a document
                    return restore(copy).then(function() {
                        return store.discard(copy);
                    });
                }
            });
        }).catch(function(err) {
            console.error("Could not restore", copy.path, err);
        });
    }

    return store.list().then(function(copies) {
        return copies.reduce(function(done, copy) {
            return done.then(function() {
                return offer(copy);
            });
        }, Promise.resolve());
    });
}
