/**
 * The shared sessions that this browser keeps, also those that were joined but
 * never opened, which are not among the recent projects. Shows names and dates,
 * never a key. Forgetting is what removing a recent project does: one question,
 * then everything goes (`session_project.ts`).
 */
import { describeError } from "../lib/notices.js";
import { button, element } from "../lib/modal.ts";
import options from "../lib/options.js";
import { sessionProjectId } from "./session_address.ts";
import { askQuestion, openDialog, returnFocus, strangers } from "./session_dialog.ts";
import { keptHoldings, type KeptHolding } from "./session_hosting.ts";
import { forgetByUser, storedSessions, type StoredSession } from "./session_project.ts";

export interface SessionListOptions {
    open(title: string, url: string): void;
    /** False while shared sessions are turned off: then they can only be forgotten */
    mayOpen: boolean;
    /** The dialog has closed and opens nothing */
    onCancel?(): void;
}

let isOpen = false;

export async function openSessionList({ open, mayOpen, onCancel }: SessionListOptions): Promise<void> {
    if (isOpen) {
        return;
    }
    isOpen = true;
    let opens = false;
    const history = zed.getService("history");
    const modal = openDialog("Shared sessions", {
        style: (c) => `
            .session { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; padding: 8px 0; border-top: 1px solid ${c.line}; }
            .session > div { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
            .session p { margin: 0; }
            #list { list-style: none; margin: 0; padding: 0; }
        `,
        onEscape: () => modal.close(),
        onClose() {
            isOpen = false;
            returnFocus();
            if (!opens) {
                onCancel?.();
            }
        }
    });
    const list = element("ul", { id: "list" });
    const said = element("p", { id: "said", role: "status" }, "Looking\u2026");
    const close = button("Close", () => modal.close(), { id: "sessions-close" });
    modal.dialog.append(
        element("h2", {}, "Shared sessions"),
        element("div", { class: "body" }, element("p", { class: "muted" }, "Sessions that this browser has joined, each with a key and an offline copy, and folders that it has shared." +
            (mayOpen ? "" : " Shared sessions are turned off in the preferences, so they can only be forgotten.")), list, said),
        element("div", { class: "footer" }, close));
    close.focus();

    /** One thing at a time */
    let busy = false;
    const once = (work: () => Promise<void>) => async () => {
        if (busy) {
            return;
        }
        busy = true;
        try {
            await work();
        } catch (error) {
            console.error("The list of shared sessions failed:", describeError(error));
            said.textContent = "That did not work (" + describeError(error) + ").";
        }
        busy = false;
    };

    function row(session: StoredSession): HTMLElement {
        const name = strangers(session.name) || "Remains of a session that was not deleted completely";
        const about = [
            session.device && "Shared by " + strangers(session.device),
            session.added !== null && "added " + new Date(session.added).toLocaleDateString(undefined, { dateStyle: "medium" })
        ].filter(Boolean).join(", ");
        const openIt = button("Open", once(async () => {
            const url = await session.address();
            const recent = await history.lookupProjectByUrl(url);
            opens = true;
            modal.close();
            open(recent?.name ?? session.name, url);
        }), { "aria-label": "Open " + name });
        const forget = button("Forget\u2026", once(async () => {
            const url = await session.address();
            const forgotten = await forgetByUser(sessionProjectId(url)!, name, () => history.removeProject(url));
            await refresh();
            if (forgotten) {
                said.textContent = "Forgotten: " + name;
            }
            close.focus();
        }), { "aria-label": "Forget " + name });
        return element("li", { class: "session" },
            element("div", {}, element("p", { class: "name" }, name), element("p", { class: "muted" }, about)),
            ...(mayOpen && session.added !== null ? [openIt] : []), forget);
    }

    /** A folder of this browser. The recent projects have it, too, whatever happens here */
    function hostedRow(kept: KeptHolding): HTMLElement {
        const name = strangers(kept.name) || "A folder that this browser no longer knows";
        const about = `Hosted by this browser${kept.sharing ? ", shared now" : ", not shared at the moment"}, first shared ` +
            new Date(kept.created).toLocaleDateString(undefined, { dateStyle: "medium" });
        const forget = button("Forget\u2026", once(async () => {
            const forgotten = await forgetHolding(kept, name);
            await refresh();
            said.textContent = forgotten;
            close.focus();
        }), { "aria-label": "Forget the shared session of " + name });
        // While it is shared, the bar has what ends it
        return element("li", { class: "session hosted" },
            element("div", {}, element("p", { class: "name" }, name), element("p", { class: "muted" }, about)), ...kept.sharing ? [] : [forget]);
    }

    async function refresh() {
        const sessions = await storedSessions();
        const hosted = await keptHoldings();
        list.replaceChildren(...hosted.map(hostedRow), ...sessions.map(row));
        said.textContent = sessions.length + hosted.length ? "" : "There are none.";
    }
    await once(refresh)();
}

/** Ends a session that this browser hosted, for good. Resolves with what to say about it */
async function forgetHolding(kept: KeptHolding, name: string): Promise<string> {
    const unwritten = await kept.unwritten();
    const yes = await askQuestion({
        title: "End this session for good?", confirm: "End for good", id: "forget", danger: true,
        about: [
            element("p", { class: "name" }, "Folder: " + name),
            element("p", {}, "The files in the folder stay as they are. The session ends for everybody:"),
            element("ul", {},
                element("li", {}, "The other devices are asked to delete their copies. This cannot be forced, and a device that is offline hears of it only when it connects."),
                element("li", {}, "Changes on them that have not arrived here are lost."),
                element("li", {}, "This browser forgets the session. The folder can be shared again, with new invitations.")),
            ...unwritten.length ? [element("p", { class: "bad" }, `Changes to ${unwritten.length} file${unwritten.length === 1 ? "" : "s"} were never written to the disk ` +
                `and are lost: ${unwritten.slice(0, 5).map(strangers).join(", ")}${unwritten.length > 5 ? " and more" : ""}. To have them written, share the folder with the same devices.`)] : [],
            element("p", {}, "This cannot be undone.")
        ]
    });
    if (!yes) {
        return "";
    }
    try {
        if (await kept.forget(false)) {
            return "Ended and forgotten: " + name;
        }
    } catch (error) {
        if ((error as { code?: string } | null)?.code === "held-elsewhere") {
            return "It is being shared from another tab. End it there.";
        }
        throw error;
    }
    const onlyHere = await askQuestion({
        title: "The relay server could not be reached", confirm: "Forget it here only", id: "forget-here", danger: true,
        about: [
            element("p", {}, "So the session was not ended, and this browser still has it. You can try again later."),
            element("p", {}, "If you forget it here only, the other devices are not told. They keep their copies, can go on among themselves, and nobody can end the session any more.")
        ]
    });
    if (onlyHere) {
        await kept.forget(true);
        return "Forgotten in this browser only: " + name;
    }
    return "Not ended: the relay server could not be reached.";
}
