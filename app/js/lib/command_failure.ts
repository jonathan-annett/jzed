/**
 * Tells the user that a command they ran did not work. The reason usually comes
 * from extension code, so it is hostile input: it is shown as text, short, on
 * one line and in quotation marks, as something the command said, in a notice
 * that has no button but "Dismiss".
 */
import { SandboxUnavailable } from "../sandbox/frame_link.ts";
import { clearNotice, showNotice } from "./notices.js";

const KEY = "command";
const MAX_REASON = 200;

/** One short line without quotation marks, control characters or marks that change the direction of text. */
export function plainLine(value: string, max: number): string {
    const line = value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/["\u201c-\u201f]/g, "'").replace(/\s+/g, " ").trim();
    return line.length > max ? line.slice(0, max) + "..." : line;
}

/** The sentence shown for a command that failed with `error`. */
export function failureText(command: string, error: unknown): string {
    const message = typeof error === "object" && error !== null && "message" in error ? error.message : error;
    const reason = typeof message === "string" ? plainLine(message, MAX_REASON) :
        typeof message === "number" ? "error " + message : "";
    return `The command \u201c${plainLine(command, 100)}\u201d did not work.` +
        (reason ? ` It reported: \u201c${reason}\u201d` : " It gave no reason; the browser's console may say more.");
}

/** Shows the notice, replacing the one of an earlier command. */
export function showCommandFailure(command: string, error: unknown): void {
    if (!(error instanceof SandboxUnavailable)) {
        // That one has a notice of its own
        showNotice(KEY, failureText(command, error));
    }
}

/** Called when the user runs another command. */
export function clearCommandFailure(): void {
    clearNotice(KEY);
}
