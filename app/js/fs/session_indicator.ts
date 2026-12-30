/**
 * The state of the open shared session: a few words in the bar with the file
 * names, more in a dialog behind them, and the request for all files.
 */
import { isUsable } from "../preferences/schema.ts";
import { showNotice } from "../lib/notices.js";
import type { FolderList, Session } from "../session/index.ts";
import { button, element } from "../lib/modal.ts";
import { SESSION_NAME } from "./session_address.ts";
import { SessionCursors } from "./session_cursors.ts";
import { DiskWatch } from "./session_disk.ts";
import { askQuestion, openDialog, returnFocus, strangers } from "./session_dialog.ts";
import { deviceName, openedSession } from "./session_project.ts";
import { SessionWatch, whoIsHere, type Person } from "./session_status.ts";

let watch: SessionWatch | null = null;
/** Shows the present state in the dialog, if it is open */
let updateDialog = () => {};

export function showIndicator(): void {
    const session = openedSession();
    const bar = document.getElementById("pathbar-wrapper");
    if (!session || !bar || watch) {
        return;
    }
    const press = document.createElement("button");
    press.type = "button";
    press.addEventListener("click", () => showState());
    const count = element("span", { id: "session-count" });
    const holder = element("div", { id: "session-status", role: "status" }, count, press);
    bar.classList.add("shared");
    bar.append(holder);
    const update = () => {
        const { tone, label, detail } = current.status;
        if (press.textContent !== label) {
            press.textContent = label;
        }
        holder.dataset.tone = tone;
        press.title = detail;
        // With the computer that has the files alone there is nothing to count
        const here = whoIsHere(session).length;
        const some = session.participants.some(({ role }) => role !== "desktop") || session.awareness.peers.length > 0;
        count.hidden = !some;
        if (count.textContent !== String(here)) {
            count.textContent = String(here);
            count.title = `${here} devices are here, this one included`;
        }
        // The names of the files make room for it
        bar.style.setProperty("--session-status", holder.offsetWidth + "px");
        updateDialog();
    };
    const disk = new DiskWatch(session, () => update());
    const current: SessionWatch = watch = new SessionWatch(session, update, undefined, () => disk.known);
    const look = () => disk.show(window.zed!.getService("editor").getActiveSession()?.filename ?? "");
    for (const event of ["switchsession", "splitswitched"] as const) {
        // Both are told before the editor is the active one
        window.zed!.getService("eventbus").on(event, () => setTimeout(look));
    }
    look();
    session.on("list", () => updateDialog());
    session.on("files", () => updateDialog());
    session.on("peers", update);
    for (const event of ["online", "offline"]) {
        window.addEventListener(event, () => current.look());
    }
    window.addEventListener("resize", update);
    update();
    const config = zed.getService("config");
    new SessionCursors(session, () => {
        // Of the user only: a project does not say who this is
        const { user } = config.getPreferenceSources(SESSION_NAME);
        return typeof user === "string" && isUsable(SESSION_NAME, user) ? user : deviceName();
    });
}

function showState(): void {
    const session = openedSession()!;
    const state = element("p", { class: "name", id: "state" });
    const detail = element("p", { id: "detail", role: "status" });
    const folder = element("p", { class: "muted", id: "folder-files" });
    const all = button("Get all files\u2026", () => {
        modal.close();
        void getAllFiles();
    }, { id: "all-files" });
    const people = element("ul", { id: "people" });
    let shown = "";
    updateDialog = () => {
        const { status } = watch!;
        const here = whoIsHere(session);
        if (JSON.stringify(here) !== shown) {
            shown = JSON.stringify(here);
            people.replaceChildren(...here.slice(0, MOST_PEOPLE).map(describePerson),
                ...(here.length > MOST_PEOPLE ? [element("li", {}, `and ${here.length - MOST_PEOPLE} more`)] : []));
        }
        state.textContent = status.label;
        if (detail.textContent !== status.detail) {
            detail.textContent = status.detail;
        }
        all.disabled = session.state === "ended";
        // With the list it is not needed to see the folder. The command stays, for a search through all files
        const list = session.folder.list();
        all.hidden = !!list;
        folder.hidden = !list;
        folder.textContent = list ? describeList(session, list) : "";
    };
    const modal = openDialog("Shared session", {
        onEscape: () => modal.close(),
        onClose() {
            updateDialog = () => {};
            returnFocus();
        }
    });
    const close = button("Close", () => modal.close(), { id: "state-close" });
    modal.dialog.append(
        element("h2", {}, "Shared session"),
        element("div", { class: "body" }, state, detail, folder,
            element("p", { class: "muted" }, "Folder: " + strangers(session.name) + (session.device ? ". Shared by: " + strangers(session.device) : "")),
            element("p", { class: "name" }, "Who is here"), people,
            element("p", { class: "muted" }, "Names are as given by each device. Nobody checks them. " +
                "Yours is the preference \u201cName in shared sessions\u201d.")),
        element("div", { class: "footer" }, all, close));
    updateDialog();
    close.focus();
}

const MOST_PEOPLE = 20;

function describePerson({ name, kind, file, you, holder }: Person): HTMLLIElement {
    return element("li", {}, element("bdi", { class: "who" }, strangers(name)),
        [you ? " (you)" : "", holder ? " (has the files)" : "", kind ? ", " + kind : ""].join(""),
        ...file === null ? [] : [", in ", element("bdi", {}, strangers(file))]);
}

function describeList(session: Session, { files, cut, refused }: FolderList): string {
    const number = (count: number) => count.toLocaleString();
    return `Files in the folder: ${number(files.length)}${cut ? " are listed, and there are more" : ""}. Files with their text in this session: ` +
        `${number(session.files.files().length)}. Opening a file adds its text to the session, for every device in it.` +
        (refused ? ` Not listed, as their names cannot be used here: ${number(refused)}.` : "");
}

let asking = false;

/** Asks the other computer for all text files, after one question. Never done without the user */
export async function getAllFiles(): Promise<void> {
    const session = openedSession();
    const say = (message: string) => showNotice("session:all-files", message, undefined, "info");
    if (!session || session.state === "ended") {
        say("There is no open shared session to ask for files.");
        return;
    }
    const already = () => say("All files were already asked for in this session, and that stays so. " +
        "The list of files grows when the other computer adds some; nothing reports when it is finished.");
    if (session.files.allFilesRequested) {
        already();
        return;
    }
    if (asking) {
        return;
    }
    asking = true;
    const yes = await askQuestion({
        title: "Get all files of this folder?", confirm: "Ask for all files", id: "all-files",
        about: [
            element("p", {}, "The other computer will share the text of all text files in the folder, up to 2,000 files or 50 MB, with every device in this session."),
            element("ul", {},
                element("li", {}, "This cannot be taken back for this session. It is done again whenever the folder is opened there."),
                ...session.files.features.has("split-sync") ? [] :
                    [element("li", {}, "With a large folder the session can become too large for a new device to join.")],
                element("li", {}, "Nothing reports when it is finished, or that it stopped at a limit."))
        ]
    });
    asking = false;
    returnFocus();
    if (!yes) {
        return;
    }
    if (openedSession()?.state === "ended") {
        say("The session has ended, so nothing was asked for.");
    } else if (session.files.allFilesRequested) {
        already();
    } else {
        session.files.requestAllFiles();
        say("Asked for all files. " + (session.holderPresent ? "" : "The other computer is away, and gets the request when it returns. ") +
            "The list of files grows as they arrive; nothing reports when it is finished.");
    }
}
