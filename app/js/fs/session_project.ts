/**
 * Session projects as a whole: joining, opening, forgetting, and what the user
 * is told meanwhile. Loaded only when the user has turned shared sessions on and
 * one is used; it in turn loads the session library, HERE AND NOWHERE ELSE
 * (`unit/session_isolation.test.ts`), with Yjs in it.
 *
 * Names, paths and reasons come from other devices. They are inserted as text
 * only, which `showGate` and `showNotice` do.
 */
import type { FileSystemBackend } from "../../types/fs";
import type { SessionProjects } from "../../types/services";
import { relayFor } from "../../deployment.ts";
import { clearNotice, describeError, showNotice } from "../lib/notices.js";
import type { EndReason, PairingOutcome, Session, SessionClient } from "../session/index.ts";
import { showGate, type Choice } from "./local_gate.ts";
import { SESSION_SCHEME, sessionProjectGone } from "./session_address.ts";
import { askToForget } from "./session_forget_dialog.ts";
import { SessionFs, type SessionTrouble } from "./session_fs.ts";
import { ENDED } from "./session_status.ts";
import { allProjects, getProject, projectFor, removeProject, removeProjectDatabase, sessionRecovery, sessionState } from "./session_store.ts";

/** How long opening waits for another device, so that new files are there at once */
const FIRST_ANSWER = 5_000;

/** The one place. It is loaded once, however often this is called */
const loadLibrary = () => import("../session/index.ts");

let client: Promise<SessionClient> | null = null;

/** One for the page, so that a session is open once */
function sessionClient(): Promise<SessionClient> {
    client ??= loadLibrary().then(({ IndexedDbStorage, SessionClient }) => {
        const relay = relayFor(location.origin);
        return new SessionClient({ relays: relay ? [relay] : [], storage: new IndexedDbStorage() });
    });
    client.catch(() => client = null);
    return client;
}

let opened: Session | null = null;

/** The session of the project that this page has open, also after its end */
export const openedSession = () => opened;

/** What the holder's user reads, and the others as long as the user has not chosen a name. It says nothing about the person */
export function deviceName(): string {
    const { platform } = (navigator as { userAgentData?: { platform?: string } }).userAgentData ?? {};
    return (platform ? platform + " · " : "") + "jZed";
}

/** See `SessionProjects` in `types/services.ts` */
export const pair: SessionProjects["pair"] = async (link, { timeout, onWaiting } = {}) => {
    const sessions = await sessionClient();
    const pairing = await sessions.pair(link, {
        device: deviceName(), ...(timeout ? { timeout } : {}), ...(onWaiting ? { onWaiting } : {})
    });
    return {
        code: pairing.code,
        cancel: () => pairing.cancel(),
        result: pairing.result.then(async (outcome: PairingOutcome) => {
            if (outcome.outcome !== "approved") {
                return outcome;
            }
            const { id, name, device, ephemeral } = outcome.session;
            if (ephemeral) {
                // Opening a project loads the page again, and such a session may not outlive it
                await sessions.forget(id);
                return { outcome: "private-note" };
            }
            // The key stays inside
            return { outcome: "approved", url: SESSION_SCHEME + (await projectFor(id)).id, title: name, device };
        })
    };
};

/**
 * Deletes the session's record, key and offline copy, and all that the editor
 * keeps about the project, but not its entry among the recent projects: the
 * caller removes that last. The order matters. The key and the copy go first and
 * together; if that fails nothing else is touched. If something later fails,
 * calling this again finishes it.
 */
export async function forget(id: string): Promise<void> {
    const project = await getProject(id);
    if (project) {
        await (await sessionClient()).forget(project.session);
    }
    await removeProject(id);
    await removeProjectDatabase(id);
}

/** What the question can say about a project. Without it the question is still asked */
async function describe(id: string): Promise<{ folder?: string; device?: string }> {
    try {
        const project = await getProject(id);
        const known = project && (await (await sessionClient()).sessions()).find((one) => one.id === project.session);
        return known ? { folder: known.name, device: known.device } : {};
    } catch (error) {
        console.warn("Could not look up the session", describeError(error));
        return {};
    }
}

/** A session that this browser keeps, for the list of them. No key and no id of the session */
export interface StoredSession {
    /** From the other side: text only. Empty if only remains are left */
    name: string;
    device: string;
    /** In ms */
    added: number | null;
    /** Its project's address. Makes the project if it was never opened */
    address(): Promise<string>;
}

/** All that is kept, whether it was ever opened or not, and what is left of sessions that could not be deleted whole */
export async function storedSessions(): Promise<StoredSession[]> {
    const sessions = (await (await sessionClient()).sessions()).filter(({ ephemeral }) => !ephemeral);
    const known = new Set(sessions.map(({ id }) => id));
    return [
        ...sessions.map(({ id, name, device, added }) => ({
            name, device, added, address: async () => SESSION_SCHEME + (await projectFor(id)).id
        })),
        ...(await allProjects()).filter(({ session }) => !known.has(session)).map(({ id }) => ({
            name: "", device: "", added: null, address: async () => SESSION_SCHEME + id
        }))
    ];
}

/**
 * The user removes the project from the recent ones, or from the list of sessions: ask once, then delete all.
 * Resolves with true if it is all gone, also the entry (`removeEntry`).
 */
export async function forgetByUser(id: string, name: string, removeEntry: () => Promise<void>): Promise<boolean> {
    if (!await askToForget({ name, ...await describe(id) })) {
        return false;
    }
    clearNotice("session:forget");
    try {
        await forget(id);
        // Last: as long as it is there, the user can try again
        await removeEntry();
        return true;
    } catch (error) {
        console.error("Could not forget the session", describeError(error));
        showNotice("session:forget", "Not everything of this session could be deleted from this browser (" +
            describeError(error) + "). Forget it again in the list of shared sessions, or remove it from the recent projects again, to finish.");
        return false;
    }
}

const toPicker: Choice = {
    label: "Back to projects",
    run: () => {
        location.href = "editor.html";
    }
};

/** Resolves when the session has files to show, or has ended */
function firstAnswer(session: Session): Promise<void> {
    return new Promise((resolve) => {
        const look = () => {
            if (session.state !== "connecting" && session.state !== "syncing") {
                done();
            }
        };
        const stop = session.on("state", look);
        const timer = setTimeout(done, FIRST_ANSWER);
        function done() {
            clearTimeout(timer);
            stop();
            resolve();
        }
        look();
    });
}

function tell(trouble: SessionTrouble): void {
    const show = (message: string) => showNotice("session:" + trouble.kind + ("path" in trouble ? ":" + trouble.path : ""), message);
    switch (trouble.kind) {
        case "too-large":
            return show(trouble.path + " is too large for a shared session: the other computer no longer saves it. " +
                "Making it smaller helps.");
        case "session-too-large":
            return show(trouble.joinable ? "A change in this session is too large to be sent to the other devices." :
                "This session is so large that no other device may be able to join it.");
        case "fits":
            return clearNotice(trouble.path ? "session:too-large:" + trouble.path : "session:session-too-large");
        case "list-cut":
            return showNotice("session:list-cut", "This folder has more files than are listed here. The list has " +
                trouble.count.toLocaleString() + " of them, those nearest to the top of the folder first.", undefined, "info");
        case "clash":
            return show("The names of these files differ only in capitals or accents, so they may be one file on the other " +
                "computer: " + trouble.paths.slice(0, 6).join(", ") + (trouble.paths.length > 6 ? " and more" : ""));
        case "refused":
            return show("Not everything in this session can be shown: " + trouble.count + " of its entries have a name or " +
                "content that is not allowed.");
        case "storage":
            return show("The changes in this session could not be stored in this browser. They are lost if the page is " +
                "closed while there is no connection.");
        case "cannot-sync":
            return show("The other computer does not answer, so this session cannot be brought up to date.");
        case "not-deleted":
            return show("The copy of this session in this browser could not be deleted.");
        case "removed":
            return show(trouble.path + " was removed from the session on another device. Its text is still shown here, but " +
                "it cannot be changed. File:Save adds the file to the session again." +
                (trouble.kept ? " As you had edited it, the text is also kept in this browser." : ""));
        case "restored":
            return clearNotice("session:removed:" + trouble.path);
        case "replaced":
            return show(trouble.path + " was replaced by another version on another device, which is shown now. The text you " +
                "had is kept in this browser and offered when this project is opened again.");
        case "ended":
            return show(ENDED[trouble.reason] + " Files that are still open here can be read and copied, but not changed. They are saved nowhere.");
    }
}

/**
 * Resolves with the backend of project `id` once its session is open. If it
 * cannot be opened a screen says so and leads away, and the promise never
 * settles. `gone` removes the project from the recent ones.
 */
export async function openSessionProject(id: string, gone: () => void): Promise<{ fs: FileSystemBackend; title: string }> {
    const stopHere = (message: string) => {
        showGate(message, [toPicker]);
        return new Promise<never>(() => {});
    };
    let session: Session;
    try {
        const project = await getProject(id);
        const sessions = await sessionClient();
        if (!project || !(await sessions.sessions()).some((known) => known.id === project.session)) {
            // Forgotten or ended, perhaps in another tab, which may not have come to the end of it
            await forget(id);
            gone();
            return await stopHere("This session is not known in this browser. It may have ended or been forgotten.");
        }
        session = await sessions.open(project.session);
        opened = session;
    } catch (error) {
        console.error("Could not open the session", error);
        return stopHere("This session could not be opened (" + ((error as Error)?.message ?? "unknown reason") + ").");
    }

    const over = async (reason: EndReason) => {
        if (reason === "left") {
            return;
        }
        try {
            // The library has deleted its own, or is doing so. Not `removeProject` alone: if the
            // key cannot be deleted, `forget` leaves all else, so that it can be tried again
            await forget(id);
            gone();
        } catch (error) {
            console.error("Could not delete what was kept of a session", describeError(error));
            tell({ kind: "not-deleted" });
        }
    };
    session.on("ended", (reason) => void over(reason));
    await firstAnswer(session);
    if (session.state === "ended") {
        const reason = await session.closed;
        await over(reason);
        return stopHere(ENDED[reason]);
    }

    const { textEdits, undoManager, wellFormed } = await loadLibrary();
    const fs = new SessionFs(session, {
        tools: { textEdits, undoManager, wellFormed },
        state: { read: () => sessionState.read(id), write: (json) => sessionState.write(id, json) },
        recovery: sessionRecovery(id),
        report: tell,
        // Forgotten in another tab: nothing more may go to the other device from here
        gone: () => sessionProjectGone(SESSION_SCHEME + id)
    });
    window.addEventListener("online", () => session.reconnectNow());
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            void session.flush();
        } else {
            session.reconnectNow();
        }
    });
    return { fs, title: session.name };
}
