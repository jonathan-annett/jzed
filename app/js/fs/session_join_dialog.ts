/**
 * The dialog that joins a shared session: a field for the pairing link, then the
 * code to be typed on the other computer, then how it ended.
 *
 * The link is a secret. It comes only from the field, which is emptied as soon as
 * pairing starts, and it goes only to the session library: into no message, no
 * address, no log and no storage. Texts of the other side are a stranger's.
 */
import type { JoinOutcome } from "../../types/services";
import { relayFor } from "../../deployment.ts";
import { describeError } from "../lib/notices.js";
import { button, element, type Colors } from "../lib/modal.ts";
import { openDialog, returnFocus, strangers } from "./session_dialog.ts";

export interface JoinDialogOptions {
    open(title: string, url: string): void;
    /**
     * Whether to wait for a press on "Open". A new tab needs one, as the browser
     * lets no page open one minutes after the last press.
     */
    ask: boolean;
    /** The dialog has closed and opens nothing */
    onCancel?(): void;
}

const style = (c: Colors) => `
#code { margin: 4px 0 12px; font: 600 48px/1.2 monospace; letter-spacing: .25em; padding-left: .25em; text-align: center; }
#code:focus { outline: none; }
#status:empty, #problem:empty { display: none; }
#link { font-family: monospace; }
label { display: block; margin-bottom: 4px; font-weight: 600; }
.quote { border-left: 3px solid ${c.line}; padding-left: 8px; }
`;

const AGAIN = " Copy a new link there to try again.";

/** What the user is told when joining did not work. `reason` is the other side's text */
export function joinFailure(result: Exclude<JoinOutcome, { outcome: "approved" }>): { message: string; reason?: string } {
    switch (result.outcome) {
        case "rejected":
            return {
                message: "The other computer did not let this device in. The code was typed wrongly, or somebody there declined." + AGAIN,
                ...(result.reason ? { reason: strangers(result.reason) } : {})
            };
        case "second-device":
            return { message: "Another device used the same link, so nobody was let in. If that was not you, somebody else has the link." + AGAIN };
        case "revoked":
            return { message: "This link is no longer valid: it was used before, or cancelled on the other computer." + AGAIN };
        case "timed-out":
            return { message: "Nobody typed the code on the other computer in time." + AGAIN };
        case "cancelled":
            return { message: "Joining was cancelled. Nothing was shared or stored." };
        case "unreachable":
            return {
                message: result.wasConnected ? "The connection was lost before the other computer let this device in." + AGAIN :
                    "The relay server could not be reached. Check the network connection, then paste the link again."
            };
        case "private-note":
            return { message: "This link is for a private note, which must not be stored, so it cannot be opened here. Nothing of it was kept." };
        case "failed":
            return {
                message: result.error.code === "storage" ?
                    "The session could not be stored in this browser, so this device did not join. The browser may have no room left." + AGAIN :
                    "The other computer sent something that is not a usable session, so this device did not join." + AGAIN
            };
    }
}

/** What the user is told about a link that cannot be used. Never what the link was */
export function linkProblem(error: unknown): string {
    switch ((error as { code?: string } | null)?.code) {
        case "bad-link":
            return "This is not a complete pairing link. Copy it again on the other computer, with \u201cCopy link\u201d.";
        case "unknown-relay":
            return "This link is for another server than the one that this editor uses, so it was not used.";
        default:
            return "Joining could not be started. Loading the page again may help.";
    }
}

let isOpen = false;

export function openJoinDialog({ open, ask, onCancel }: JoinDialogOptions): void {
    if (isOpen) {
        return;
    }
    isOpen = true;
    /** Ends the attempt that is under way, if any */
    let stop = () => {};
    let opens = false;
    const modal = openDialog("Join a shared session", {
        style,
        onEscape: () => modal.close(),
        onClose() {
            isOpen = false;
            stop();
            returnFocus();
            if (!opens) {
                onCancel?.();
            }
        }
    });
    const { dialog } = modal;
    const title = () => element("h2", {}, "Join a shared session");
    const show = (body: (Node | string)[], ...buttons: HTMLButtonElement[]) =>
        dialog.replaceChildren(title(), element("div", { class: "body" }, ...body), element("div", { class: "footer" }, ...buttons));
    const cancel = (label = "Cancel") => button(label, () => modal.close(), { id: "join-cancel" });

    function showLink(problem = "") {
        const input = element("input", {
            id: "link", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false", "aria-describedby": "how problem"
        });
        const said = element("p", { id: "problem", class: "bad", role: "alert" });
        const join = () => {
            const link = input.value.trim();
            input.value = "";
            if (link) {
                void start(link);
            } else {
                said.textContent = "Paste the link first.";
                input.focus();
            }
        };
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && event.isTrusted && !event.repeat && !event.isComposing) {
                event.preventDefault();
                join();
            }
        });
        show([
            element("p", { id: "how" }, "On the computer that has the folder, open the folder in aceedit and choose \u201cPair phone\u201d, or in jZed and choose \u201cShare This Folder\u201d. Then \u201cCopy link\u201d."),
            element("label", { for: "link" }, "Pairing link"), input, said
        ], cancel(), button("Join", join, { id: "join" }));
        input.focus();
        // After it is in the page, so that it is read out
        said.textContent = problem;
    }

    async function start(link: string) {
        let stopped = false;
        let cancelPairing = () => {};
        stop = () => {
            stopped = true;
            cancelPairing();
        };
        const status = element("p", { id: "status", class: "muted", role: "status" }, "Connecting\u2026");
        const stay = cancel();
        show([status], stay);
        stay.focus();
        let result: JoinOutcome;
        try {
            const pairing = zed.getService("session_projects").pair(link, {
                onWaiting: () => status.textContent = "Waiting for the other computer\u2026"
            });
            // Nothing here needs it any more
            link = "";
            const { code, cancel: end, result: ending } = await pairing;
            cancelPairing = end;
            if (stopped) {
                end();
                return;
            }
            // The keyboard is here and not on a button, so that a second Return does not cancel
            const digits = element("p", { id: "code", tabindex: "-1", role: "group", "aria-label": "Code " + [...code].join(" ") }, code);
            show([
                element("p", {}, "Type these four digits on the other computer:"), digits, status,
                element("p", { class: "muted" }, "The code shows the other computer that this is your device. It does not show you " +
                    "whose computer that is: use only a link that you copied yourself, and check that the other computer says it worked, too.")
            ], stay);
            digits.focus();
            result = await ending;
        } catch (error) {
            if (!stopped) {
                const { code } = (error ?? {}) as { code?: string };
                if (code !== "bad-link" && code !== "unknown-relay") {
                    console.error("Could not start joining a session:", describeError(error));
                }
                showLink(linkProblem(error));
            }
            return;
        }
        stop = () => {};
        if (stopped) {
            return;
        }
        if (result.outcome === "approved") {
            joined(result);
        } else {
            const { message, reason } = joinFailure(result);
            const again = button("Try again", () => showLink(), { id: "join-again" });
            show([
                element("p", { id: "outcome", role: "alert" }, message),
                ...(reason ? [element("p", {}, "The other computer says:"), element("p", { class: "quote" }, reason)] : [])
            ], cancel("Close"), again);
            again.focus();
        }
    }

    function joined({ url, title, device }: Extract<JoinOutcome, { outcome: "approved" }>) {
        const go = () => {
            opens = true;
            modal.close();
            open(title, url);
        };
        if (!ask) {
            go();
            return;
        }
        const yes = button("Open", go, { id: "join-open" });
        show([
            element("p", { id: "outcome", role: "status" }, "This device has joined."),
            element("p", { class: "name" }, "Folder: " + strangers(title)),
            ...(device ? [element("p", { class: "name" }, "Shared by: " + strangers(device))] : []),
            element("p", { class: "muted" }, "It opens in a tab of its own. Later it is under \u201cShared sessions\u201d, and once opened also in the recent projects.")
        ], cancel("Not now"), yes);
        yes.focus();
    }

    showLink(relayFor(location.origin) ? "" : "This editor's address has no relay server, so it cannot join sessions.");
}
