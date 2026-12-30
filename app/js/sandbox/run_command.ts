/** Runs an editor command by name for extension code. */
import type { ZedSession } from "../../types/ace";
import opts from "../lib/options.js";
import { allow } from "./api.ts";
import { commandRefusal, documentRefusal } from "./policy.ts";
import { isRestricted, type Principal } from "./principal.ts";

/** Whether the open project is the user's configuration. */
export function inConfigProject(): boolean {
    return String((opts as { get(name: string): unknown }).get("url") ?? "").startsWith("config:");
}

/**
 * Runs `name` on `session` in the active editor, with `info` as extra
 * arguments. A command implemented by a script runs with the rights of the
 * caller if that is restricted; one built into the editor must be on the list
 * of those that extensions may run, and acts on a document they may change.
 */
export function runForExtension(caller: Principal, name: string, info: object | undefined, session: ZedSession): Promise<unknown> {
    const command = zed.getService("command");
    const definition = command.lookup(name);
    if (!definition) {
        return Promise.reject(new Error("No such command: " + name));
    }
    allow(commandRefusal(caller, name, command.facts(name)));
    const edit = zed.getService("editor").getActiveEditor();
    if (isRestricted(caller) && !definition.sandboxed) {
        // These act on the editor, whatever session they are given
        for (const target of [edit.getSession(), session]) {
            allow(documentRefusal(caller, target.filename, true, inConfigProject()));
        }
    }
    return command.execWith({ caller, ...(info ? { info } : {}) }, name, edit, session);
}
