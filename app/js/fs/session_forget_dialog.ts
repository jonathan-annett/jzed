/**
 * The question before a shared session is forgotten, which deletes changes that
 * only this browser may have.
 *
 * The names are a stranger's text: inserted as text only, on one line, cut short.
 */
import { element } from "../lib/modal.ts";
import { askQuestion, strangers } from "./session_dialog.ts";

/** Resolves to true only if the user chooses to forget */
export function askToForget(session: { name: string; folder?: string; device?: string }): Promise<boolean> {
    const line = (label: string, value: string | undefined) =>
        value ? [element("p", { class: "name" }, label + ": " + strangers(value))] : [];
    return askQuestion({
        title: "Forget this shared session?", confirm: "Forget session", id: "forget", danger: true,
        about: [
            ...line("Session", session.name),
            ...line("Folder", session.folder),
            ...line("Shared by", session.device),
            element("p", {}, "This deletes from this browser:"),
            element("ul", {},
                element("li", {}, "the key of the session: joining it again needs a new link"),
                element("li", {}, "the offline copy of its files, including changes that have not been sent to the other device"),
                element("li", {}, "what the editor saved about it: open files, recovery copies, the symbol index and its entry in the recent projects")),
            element("p", {}, "The files on the other device are not touched. This cannot be undone.")
        ]
    });
}
