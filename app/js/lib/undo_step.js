/**
 * Where one step to undo ends and the next begins.
 *
 * ACE adds each change to the step before until a timer of no duration has run
 * (`EditSession.$informUndoManager`). Keys pressed quickly, or a busy page, get
 * ahead of that timer, and one undo then took back a cut and the paste after
 * it. So a command says itself that it starts a step. ACE's own rule for what
 * it joins up after all (typing by word, Backspace after Backspace) is applied
 * by each command after this, as before.
 */

// How many commands are running, one inside the other: one that another runs (a
// macro, an accepted completion) is a part of its step
var running = 0;
// Whether the command that is running has run others
var ranOthers = false;

/**
 * Runs `run`, which does a command or something else that the user did at once,
 * as the beginning of a step of the session. `command` is the command as ACE
 * has it, if it has it; `edit` is the editor of a command that ACE runs.
 */
export function asOneStep(session, command, run, edit) {
    var operation = session && session.curOp;
    // What ACE calls an operation: with a name, a command that someone else
    // started (composed input, say); without, changes made by no command
    var name = operation && operation.command.name;
    var part = running || name && name !== "mouse" && operation.command !== command;
    if (!part && session && session.markUndoGroup) {
        // Ended here, or ACE takes the command before it for the one before
        // this, and could join the two
        if (operation && !name) {
            session.endOperation();
        }
        session.markUndoGroup();
    }
    // ACE's command inside another one. (A command of ours inside ACE's is the
    // same command, on its way from the key to what it does.)
    if (running && edit) {
        ranOthers = true;
        // ACE's rule would compare it with what came before the whole command,
        // and join a replayed letter to the letter typed before the replay
        edit.prevOp = {};
    }
    running++;
    try {
        return run();
    } finally {
        running--;
        if (!running && ranOthers) {
            ranOthers = false;
            // Nor is what comes next to be joined to the last of those inside
            if (session) {
                session.prevOp = {};
            }
        }
    }
}

/** Makes every command of an ACE command manager (keys, ACE's menus) a step. */
export function stepPerCommand(commands, edit) {
    var exec = commands.exec;
    commands.exec = function(command, editor, args) {
        var self = this;
        var target = editor || edit;
        return asOneStep(target.session, typeof command === "string" ? this.commands[command] : command, function() {
            return exec.call(self, command, editor, args);
        }, target);
    };
}
