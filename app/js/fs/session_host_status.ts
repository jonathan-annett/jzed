/**
 * What the user is told while this browser shares a folder: the words in the bar,
 * the notices of the library, why a text is not on the disk, how an invitation
 * ended. "On the disk" is said only of text that the library has written.
 *
 * Names and paths come from other devices: insert all of this as text.
 *
 * No page and no library, so that it can be tested alone.
 */
import type { CodeAnswer, HoldingEnd, HostNotice, InvitationOutcome, Unsaved } from "./session_hosting.ts";
import type { ConnectionState, DiskState } from "../session/index.ts";
import type { Status } from "./session_status.ts";
import { EXTENSIONS_REFUSAL } from "./session_host_rules.ts";

const ALWAYS_CLOSED = "So are .git, node_modules and zedconfig.json. Guests do not see them. Passwords in other files are not found.";

/** What is closed, by whether the user's expression for hidden files is the default */
export const closedFiles = (byDefault: boolean) => (byDefault ?
    "Files that often hold passwords or keys are closed: .env, *.pem, *.key, id_rsa and similar names. " :
    "Files and folders whose names your expression matches are closed. ") + ALWAYS_CLOSED;

/** The expression as a line of a dialog shows it */
export const shortExpression = (expression: string) => expression.length > 90 ? expression.slice(0, 90) + "\u2026" : expression;

export const HIDDEN_INVALID = "What you have set for the hidden files cannot be used, so the default is in force.";

export const HIDDEN_CHANGED = "Sharing was stopped, as the files hidden from guests were changed. Share the folder again to go on with the new setting. " +
    "A device that already had a file keeps its copy.";

/** For files of the last time that are closed now */
export function takenOutText(files: readonly { path: string; unwritten: string | null }[]): string {
    const names = files.slice(0, 5).map(({ path }) => path).join(", ") + (files.length > 5 ? ` and ${files.length - 5} more` : "");
    return `Not shared any more, as it is hidden from guests now: ${names}. Your files stay as they are. A device that already had one keeps its copy.` +
        (files.some(({ unwritten }) => unwritten !== null) ?
            " Changes that had not reached the disk are kept in this browser and offered when the folder is opened again." : "");
}

export const INVITING = "Guests can read and change every text file in this folder, except the closed ones. " +
    "Invite only devices and people you would let use your keyboard.";

export interface HostKnown {
    state: ConnectionState;
    /** Devices that are here, besides this one */
    others: number;
    disk: DiskState;
    /** Files whose text could not be written */
    unsaved: number;
    /** For longer than a moment, something is not on the disk yet */
    pending: boolean;
    /** The connection was closed for good, as too much was sent */
    tooLarge: boolean;
}

const files = (count: number) => `${count} file${count === 1 ? "" : "s"}`;
export const devices = (count: number) => count === 0 ? "nobody else here" : `${count} device${count === 1 ? "" : "s"}`;

/** It begins with "Sharing" in every state, so that nobody misses that it is on */
export function describeHosting({ state, others, disk, unsaved, pending, tooLarge }: HostKnown): Status {
    const connected = state === "syncing" || state === "synced";
    const where = connected ? devices(others) : "not connected";
    const reach = connected ? others ? "Changes go to the other devices at once. " : "No other device is connected. " :
        "There is no connection to the relay server. Changes are sent when it is back. ";
    if (tooLarge) {
        return {
            tone: "bad", label: "Sharing stopped working \u00b7 too much was sent",
            detail: "The other devices sent more than this browser can hold, so the connection was closed. What had arrived is still written to the disk. Stop sharing, and start again if you want to go on."
        };
    }
    if (disk !== "writable") {
        return {
            tone: "bad", label: "Sharing \u00b7 folder cannot be written",
            detail: "The browser may not write to this folder now. " + reach + "They are written to the disk when access is allowed again."
        };
    }
    if (unsaved) {
        return { tone: "bad", label: `Sharing \u00b7 ${where} \u00b7 ${files(unsaved)} not on disk`, detail: reach + `The text of ${files(unsaved)} could not be written to the disk. See below.` };
    }
    return {
        tone: connected ? "good" : "wait", label: `Sharing \u00b7 ${where}${pending ? " \u00b7 not on disk yet" : ""}`,
        detail: reach + (pending ? "The last changes are not on the disk yet." : "All shared files are on the disk.")
    };
}

export function noticeText(notice: HostNotice): string {
    switch (notice.kind) {
        case "conflict":
            return `${notice.path} was changed at the same place on the disk and in the session. It has the text of the session now. The text from the disk is in ${notice.copy}.`;
        case "name-taken":
            return `A guest made a file with the name ${notice.path}, which was taken. Their text is in ${notice.copy}. Your file was not touched.`;
        case "refused":
            return `A guest tried to add ${notice.path || "a file without a name"}. It was taken out and not written. ${notice.reason}.`;
        case "limit":
            return `A limit was reached. ${notice.reason}.`;
    }
}

const REASONS: Record<Unsaved["code"], string> = {
    "no-permission": "The browser may not write to the folder now.",
    missing: "Another program deleted the file. It is not made again unless you say so.",
    "too-large": "It is too large to be saved.",
    "not-text": "The file on the disk, or what a guest put in its place, is not text.",
    error: "It could not be written."
};

export const unsavedReason = ({ code, message }: Unsaved) => code === "error" ? message || REASONS.error : REASONS[code];

/** Every way in which an invitation ends without the user having closed it */
export function invitationEnd(result: InvitationOutcome): { good: boolean; message: string; device?: string } {
    const bad = (message: string) => ({ good: false, message });
    switch (result.outcome) {
        case "approved":
            return {
                good: true, device: result.device, message: result.confirmed ? "The other device is in. This link no longer works." :
                    "The code was right and the session was sent, but the other device did not say that it has it. Look there whether it worked. This link no longer works."
            };
        case "second-device":
            return bad("A second device used the same link, so nobody was let in. If that was not you, somebody else has the link. Send the next one another way.");
        case "too-many-attempts":
            return bad("The code was wrong five times, so nobody was let in. Make sure that the digits come from the device that you want to invite.");
        case "timed-out":
            return bad("Five minutes have passed, so this link no longer works. Nobody was let in.");
        case "cancelled":
            return bad("The invitation was cancelled. Nobody was let in.");
        case "unreachable":
            return bad(result.wasConnected ? "The connection was lost, so this link no longer works. Nobody was let in." : NO_RELAY);
        case "revoked":
            return bad("The relay server closed this invitation. Nobody was let in.");
        case "failed":
            return bad("The other device sent something that cannot be used. Nobody was let in.");
    }
}

export const NO_RELAY = "The relay server could not be reached, so nobody can be invited now. Check the network connection.";

/** After digits were entered that did not let anybody in */
export function codeProblem(answer: Exclude<CodeAnswer, "right">, left: number): string {
    switch (answer) {
        case "wrong":
            return `That is not the code of the other device. ${left} ${left === 1 ? "attempt" : "attempts"} left.`;
        case "malformed":
            return "Type all four digits.";
        case "nobody":
            return "No device has used the link yet. The digits are shown there.";
        case "ignored":
            return "";
    }
}

/** Why it is not shared any more, if the user of this side did not do it */
export function hostingEnd(reason: HoldingEnd): string | null {
    switch (reason) {
        case "stopped":
        case "revoked":
            return null;
        case "revoked-elsewhere":
            return "This folder is no longer shared. The session was ended for good, in another tab or by the relay server. Your files stay as they are.";
        case "lock-lost":
            return "This folder is no longer shared from this tab, because another tab took over.";
        case "not-allowed":
            return "Sharing was stopped. " + EXTENSIONS_REFUSAL;
        case "forgotten":
            return "This folder is no longer shared. Its session was forgotten in another tab.";
    }
}

/** Why it could not begin */
export function startProblem(error: unknown): string {
    switch ((error as { code?: string } | null)?.code) {
        case "held-elsewhere":
            return "This folder is already shared from another tab or window of this browser. Use that one, or stop sharing there first.";
        case "has-extensions":
            return EXTENSIONS_REFUSAL;
        case "unknown-relay":
            return "The last session of this folder is on a server that this editor no longer uses. Forget it in the list \u201cShared sessions\u201d, then share the folder again.";
        case "not-saved":
            return "Some open files have changes that could not be saved. Save them first. Nothing is shared yet, and nothing was lost.";
        case "unwritten":
            return "Some changes from the last time were never written to the disk, and starting anew would delete them. Share with the same devices first, so that they are written.";
        case "unreachable":
            return "The relay server could not be reached, so the last session could not be ended. Its devices would still be let in. Nothing is shared. Try again later.";
        case "permission":
            return "The browser may not read this folder now. Allow access to it, then try again.";
        case "storage":
        case "bad-record":
            return "What this browser keeps about the last session cannot be read. Forget it in the list \u201cShared sessions\u201d, then share the folder again.";
        default:
            return "Sharing could not be started. Loading the page again may help.";
    }
}
