/**
 * The interface for sharing the open folder: the question before it, the
 * invitation, the sign in the bar with the file names, what is behind it, and the
 * three ways to end it.
 *
 * The link of an invitation is a secret. It is in the field of the open dialog and
 * where the user copies it to, and in no message, address, log or storage. Closing
 * the dialog ends the invitation and drops it.
 */
import { button, element, type Colors, type Modal } from "../lib/modal.ts";
import { describeError, showNotice } from "../lib/notices.js";
import options from "../lib/options.js";
import { UNNAMED, whoIsHere } from "./session_status.ts";
import { askQuestion, BUTTON_DELAY, openDialog, returnFocus, strangers } from "./session_dialog.ts";
import { EXTENSIONS_REFUSAL, shareRefusal } from "./session_host_rules.ts";
import { DEFAULT_HIDDEN_FILES } from "../preferences/schema.ts";
import { hiddenNow, hosting, refusedNow, sharedBefore, startSharing, type Hosting, type Invitation } from "./session_hosting.ts";
import {
    closedFiles, codeProblem, describeHosting, HIDDEN_INVALID, invitationEnd, INVITING, NO_RELAY, shortExpression, startProblem, unsavedReason
} from "./session_host_status.ts";

const style = (c: Colors) => `
.warning { padding: 8px 10px; border-radius: 4px; background: ${c.warnBack}; color: ${c.warn}; font-weight: 600; }
.row { display: flex; gap: 8px; margin-bottom: 8px; }
.row input { flex: 1 1 auto; min-width: 0; }
.row button { flex: none; }
#digits { flex: 0 1 140px; font: 600 24px/1.2 monospace; letter-spacing: .25em; text-align: center; }
label { display: block; margin-bottom: 4px; font-weight: 600; }
#asking:empty, #problem:empty { display: none; }
li button { margin-left: 6px; min-height: 24px; padding: 1px 8px; }
#notices { max-height: 180px; overflow-y: auto; }
#hidden { overflow-wrap: anywhere; }
#hidden button { margin-left: 6px; min-height: 24px; padding: 1px 8px; }
#host-end { color: ${c.bad}; border-color: ${c.bad}; }
`;

const TITLE = "Share this folder";
let isOpen = false;

/** A dialog whose content changes. One at a time */
function openPages(label: string, onClose: () => void) {
    isOpen = true;
    const modal: Modal = openDialog(label, {
        style,
        onEscape: () => modal.close(),
        onClose() {
            isOpen = false;
            onClose();
        }
    });
    return {
        modal,
        show: (body: (Node | string)[], ...buttons: HTMLButtonElement[]) =>
            modal.dialog.replaceChildren(element("h2", {}, label), element("div", { class: "body" }, ...body), element("div", { class: "footer" }, ...buttons))
    };
}

const paragraph = (text: string, attributes: Record<string, string> = {}) => element("p", attributes, text);

/** What is hidden from guests, in one line, with the way to the preference */
function hiddenLine({ expression, invalid }: ReturnType<typeof hiddenNow>, change: () => void): (Node | string)[] {
    const byDefault = expression === DEFAULT_HIDDEN_FILES;
    return [
        paragraph(closedFiles(byDefault), { id: "closed-files" }),
        ...invalid ? [paragraph(HIDDEN_INVALID, { id: "hidden-invalid", class: "warning" })] : [],
        element("p", { id: "hidden" }, byDefault ? "Hidden from guests (the default): " : "Hidden from guests: ",
            element("code", { title: expression }, shortExpression(expression)), button("Change\u2026", change, { id: "hidden-change" }))
    ];
}

/** Loaded only when it is asked for, as by its command */
async function openHiddenPreference(close: () => void): Promise<void> {
    try {
        const { openPreferences } = await import("../preferences/dialog.ts");
        close();
        openPreferences({ filter: "hidden from guests", active: "hostHiddenFiles" });
    } catch (error) {
        console.error("Could not open the preferences:", describeError(error));
        showNotice("hosting:failed", "The preferences could not be loaded. Loading the page again may help.");
    }
}

/** The question whether to share the open folder. If it is shared already: how that is going */
export async function openShareDialog(): Promise<void> {
    if (isOpen) {
        return;
    }
    const running = hosting();
    if (running) {
        showHosting(running);
        return;
    }
    let closed = false;
    /** The dialog makes room for the next one, which takes the keyboard */
    let next: (() => void) | null = null;
    const { modal, show } = openPages(TITLE, () => {
        closed = true;
        if (next) {
            next();
        } else {
            returnFocus();
        }
    });
    const close = (label: string) => button(label, () => modal.close(), { id: "share-cancel" });
    const refuse = (message: string) => {
        const ok = close("Close");
        show([paragraph(message, { id: "refusal", role: "alert" })], ok);
        ok.focus();
    };
    const wait = (message: string) => {
        const cancel = close("Cancel");
        show([paragraph(message, { class: "muted", role: "status" })], cancel);
        cancel.focus();
    };
    const reason = shareRefusal(options.get("url") ?? "");
    if (reason) {
        refuse(reason);
        return;
    }
    wait("Looking at the folder\u2026");
    let before: boolean;
    try {
        if (await refusedNow()) {
            if (!closed) {
                refuse(EXTENSIONS_REFUSAL);
            }
            return;
        }
        before = await sharedBefore();
    } catch (error) {
        console.error("Could not look at the folder:", describeError(error));
        if (!closed) {
            refuse(startProblem(error));
        }
        return;
    }
    if (closed) {
        return;
    }
    ask();

    function ask() {
        const cancel = close("Cancel");
        const go = (label: string, id: string, anew: boolean) => {
            const yes = button(label, () => void start(anew), { id, disabled: "" });
            setTimeout(() => yes.disabled = false, BUTTON_DELAY);
            return yes;
        };
        show([
            paragraph(INVITING, { id: "warning", class: "warning" }),
            ...hiddenLine(hiddenNow(), () => void openHiddenPreference(() => modal.close())),
            element("ul", {},
                element("li", {}, "What they change is written to your disk within seconds. No copy is made of what they delete, so have a backup or use version control."),
                element("li", {}, "jZed runs nothing that they write. Other programs may, such as a build that you start later."),
                element("li", {}, "Their devices keep a copy of what is shared, not encrypted."),
                element("li", {}, "It goes through the relay server at aceedit.net, encrypted. The server sees addresses, times and sizes."),
                element("li", {}, "Sharing goes on until you stop it or close this tab. It never starts by itself.")),
            ...before ? [paragraph("This folder was shared before. With the same devices, everybody who was let in then can come back without a code. " +
                "Starting anew ends the last session, and nobody is in the new one.", { id: "before" })] : []
        ], ...before ? [go("Same devices as last time", "share-same", false), go("Start anew", "share-anew", true)] : [go("Share this folder", "share-start", false)], cancel);
        modal.dialog.setAttribute("aria-describedby", "warning");
        cancel.focus();
    }

    let busy = false;
    async function start(anew: boolean) {
        if (busy) {
            return;
        }
        busy = true;
        wait("Starting\u2026");
        try {
            const started = await startSharing({ anew, onEnd: hideSign });
            showSign(started);
            if (closed) {
                // It was cancelled while it was starting
                await started.stop();
                return;
            }
            next = () => before && !anew ? showHosting(started) : openInvitation(started);
            modal.close();
        } catch (error) {
            console.warn("Sharing was not started:", (error as { code?: string } | null)?.code ?? describeError(error));
            if (!closed) {
                refuse(startProblem(error));
            }
        } finally {
            busy = false;
        }
    }
}

// ---- inviting ---------------------------------------------------------------------------------------

function openInvitation(sharing: Hosting): void {
    if (isOpen) {
        return;
    }
    /** The one that is shown */
    let invitation: Invitation | null = null;
    let closed = false;
    const { modal, show } = openPages("Invite a device", () => {
        closed = true;
        drop();
        returnFocus();
    });
    let field: HTMLInputElement | null = null;
    function drop() {
        invitation?.cancel();
        invitation = null;
        if (field) {
            field.value = "";
            field = null;
        }
    }
    const close = (label: string) => button(label, () => modal.close(), { id: "invite-close" });
    const said = "The folder stays shared until you stop it: press \u201cSharing\u201d in the bar with the file name.";

    function over(message: string, good: boolean, ...more: Node[]) {
        drop();
        const again = button(good ? "Invite another device" : "New invitation", () => void begin(), { id: "invite-again" });
        const done = close("Close");
        show([paragraph(message, { id: "outcome", role: "alert" }), ...more, paragraph(said, { class: "muted" })], again, done);
        (good ? done : again).focus();
    }

    async function begin() {
        const stay = close("Cancel");
        show([paragraph("Making an invitation\u2026", { class: "muted", role: "status" })], stay);
        stay.focus();
        const asking = element("p", { id: "asking", role: "status" }, "Waiting for the other device to use the link\u2026");
        let made: Invitation;
        try {
            await sharing.connected();
            made = await sharing.held.invite({
                onDevice(device) {
                    asking.replaceChildren(element("bdi", { class: "who" }, strangers(device) || UNNAMED), " uses the link and shows four digits.");
                }
            });
        } catch (error) {
            if ((error as { code?: string }).code !== "unreachable") {
                console.error("Could not make an invitation:", describeError(error));
            }
            if (!closed) {
                over(NO_RELAY, false);
            }
            return;
        }
        if (closed) {
            made.cancel();
            return;
        }
        invitation = made;
        void made.result.then((result) => {
            if (closed || invitation !== made) {
                return;
            }
            const { good, message, device } = invitationEnd(result);
            over(message, good, ...device ? [element("p", { class: "name" }, "Device: ", element("bdi", {}, strangers(device) || UNNAMED))] : []);
        });
        showInvitation(made, asking);
    }

    function showInvitation(made: Invitation, asking: HTMLElement) {
        const link = field = element("input", { id: "invite-link", type: "text", readonly: "", autocomplete: "off", spellcheck: "false", "aria-describedby": "link-help" });
        link.value = made.link;
        link.addEventListener("focus", () => link.select());
        const copied = element("span", { id: "copied", role: "status" });
        const copy = button("Copy link", () => {
            // Only within the press; the browser asks for no more
            navigator.clipboard.writeText(made.link).then(() => copied.textContent = "Copied. ", () => {
                copied.textContent = "The browser did not let it be copied. Copy it from the field. ";
                link.focus();
            });
        }, { id: "copy-link" });
        const digits = element("input", { id: "digits", type: "text", inputmode: "numeric", maxlength: "4", autocomplete: "off", spellcheck: "false", "aria-describedby": "asking problem" });
        const problem = element("p", { id: "problem", class: "bad", role: "alert" });
        let checking = false;
        const enter = async () => {
            if (checking) {
                return;
            }
            checking = true;
            const answer = await made.enter(digits.value.trim());
            checking = false;
            if (answer !== "right" && invitation === made) {
                problem.textContent = codeProblem(answer, made.attemptsLeft);
                if (answer === "wrong") {
                    digits.value = "";
                }
                digits.focus();
            }
        };
        digits.addEventListener("input", () => {
            digits.value = digits.value.replace(/\D/g, "");
        });
        digits.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && event.isTrusted && !event.repeat && !event.isComposing) {
                event.preventDefault();
                void enter();
            }
        });
        show([
            element("label", { for: "invite-link" }, "1. Send this link to the other device"),
            element("div", { class: "row" }, link, copy),
            element("p", { class: "muted", id: "link-help" }, copied, "It lets in one device, once, within five minutes. " +
                "In jZed, paste it into \u201cJoin a shared session\u201d: then no page of the relay server is involved. " +
                "On a phone it can be opened as an address; that page comes from the relay server and gets the key of the session."),
            element("label", { for: "digits" }, "2. Type the four digits that it shows"),
            element("div", { class: "row" }, digits, button("Let in", () => void enter(), { id: "let-in" })),
            asking, problem,
            paragraph("Type digits only if you see them on the device that you want to let in, or hear them from its user.", { class: "muted" })
        ], close("Cancel invitation"));
        copy.focus();
    }
    void begin();
}

// ---- the sign -----------------------------------------------------------------------------------------

let sign: { remove(): void } | null = null;

function known(sharing: Hosting) {
    const { held } = sharing;
    // Another that says it has the files is a guest like the others
    const people = whoIsHere({
        state: navigator.onLine ? held.state : "offline", device: "", awareness: held.awareness, files: held.files, folder: { listed: () => null },
        participants: held.participants.map((one) => ({ ...one, role: "phone" as const }))
    });
    const others = people.filter(({ you }) => !you);
    return {
        people, status: describeHosting({
            state: navigator.onLine ? held.state : "offline", others: others.length, disk: held.diskState, unsaved: held.unsaved().size,
            pending: sharing.pending, tooLarge: sharing.tooLarge
        })
    };
}

/** In the bar with the file names, as long as the folder is shared */
function showSign(sharing: Hosting): void {
    const bar = document.getElementById("pathbar-wrapper");
    if (!bar || hosting() !== sharing) {
        return;
    }
    const press = element("button", { type: "button" });
    press.addEventListener("click", () => {
        if (!isOpen) {
            showHosting(sharing);
        }
    });
    const holder = element("div", { id: "session-status", role: "status" }, press);
    bar.classList.add("shared");
    bar.append(holder);
    const update = () => {
        const { tone, label, detail } = known(sharing).status;
        if (press.textContent !== label) {
            press.textContent = label;
        }
        holder.dataset.tone = tone;
        press.title = detail;
        bar.style.setProperty("--session-status", holder.offsetWidth + "px");
    };
    const over = new AbortController();
    const stop = sharing.onChange(update);
    for (const event of ["online", "offline", "resize"]) {
        window.addEventListener(event, update, { signal: over.signal });
    }
    sign = {
        remove() {
            over.abort();
            stop();
            holder.remove();
            bar.classList.remove("shared");
            bar.style.removeProperty("--session-status");
        }
    };
    update();
}

function hideSign(): void {
    sign?.remove();
    sign = null;
}

// ---- behind the sign ---------------------------------------------------------------------------------------

const MOST = 20;

/** Puts new content in only if it is other than before: a button in it may have the focus */
function filler(list: HTMLElement) {
    let shown = "";
    return (state: unknown, make: () => Node[]) => {
        const now = JSON.stringify(state);
        if (now !== shown) {
            shown = now;
            list.replaceChildren(...make());
        }
    };
}

function showHosting(sharing: Hosting): void {
    if (isOpen) {
        return;
    }
    const state = element("p", { class: "name", id: "state" });
    const detail = element("p", { id: "detail", role: "status" });
    const people = element("ul", { id: "people" });
    const unsaved = element("ul", { id: "unsaved" });
    const unsavedPart = element("div", {}, element("p", { class: "bad" }, "Not on the disk"), unsaved);
    const notices = element("ul", { id: "notices" });
    const noticesPart = element("div", {}, element("p", { class: "name" }, "What happened"), notices);
    const [fillPeople, fillUnsaved, fillNotices] = [people, unsaved, notices].map(filler) as [ReturnType<typeof filler>, ReturnType<typeof filler>, ReturnType<typeof filler>];
    const update = () => {
        if (hosting() !== sharing) {
            modal.close();
            return;
        }
        const { status, people: here } = known(sharing);
        state.textContent = status.label;
        if (detail.textContent !== status.detail) {
            detail.textContent = status.detail;
        }
        fillPeople(here, () => [...here.slice(0, MOST).map(({ name, kind, file, you }) => element("li", {}, element("bdi", { class: "who" }, strangers(name)),
            you ? " (you, with the files)" : "", kind ? ", " + kind : "", ...file === null ? [] : [", in ", element("bdi", {}, strangers(file))])),
        ...here.length > MOST ? [element("li", {}, `and ${here.length - MOST} more`)] : []]);
        const failed = [...sharing.held.unsaved()];
        unsavedPart.hidden = !failed.length;
        fillUnsaved(failed, () => [...failed.slice(0, MOST).map(([path, why]) => element("li", {}, element("bdi", {}, strangers(path)), ": " + strangers(unsavedReason(why)),
            ...why.code === "missing" ? [button("Make it again", () => sharing.held.restore(path))] : [])),
        ...failed.length > MOST ? [element("li", {}, `and ${failed.length - MOST} more`)] : []]);
        noticesPart.hidden = !sharing.notices.length;
        fillNotices(sharing.notices, () => sharing.notices.map((text) => element("li", {}, text)));
    };
    let next: (() => void) | null = null;
    const { modal, show } = openPages("You are sharing this folder", () => {
        stop();
        if (next) {
            next();
        } else {
            returnFocus();
        }
    });
    const stop = sharing.onChange(update);
    /** Closes this one and goes on with another */
    const then = (label: string, id: string, work: () => void) => button(label, () => {
        next = work;
        modal.close();
    }, { id });
    const close = button("Close", () => modal.close(), { id: "host-close" });
    show([
        state, detail, unsavedPart,
        paragraph("Who is here", { class: "name" }), people,
        paragraph("Names are as given by each device. Nobody checks them.", { class: "muted" }),
        noticesPart, paragraph(INVITING, { class: "muted" }),
        ...hiddenLine(sharing.hidden, () => void openHiddenPreference(() => modal.close()))
    ],
    then("Invite another device\u2026", "host-invite", () => openInvitation(sharing)),
    then("Stop sharing\u2026", "host-stop", () => void stopSharing(sharing)),
    then("Unpair all devices\u2026", "host-unpair", () => void unpairAll(sharing)),
    then("End for good\u2026", "host-end", () => void endForGood(sharing)),
    close);
    update();
    close.focus();
}

// ---- the three ways to end it ------------------------------------------------------------------------------------

function points(...texts: string[]) {
    return element("ul", {}, ...texts.map((text) => element("li", {}, text)));
}

/** The files whose text is nowhere on the disk, as lines for a question */
function missing(sharing: Hosting): Node[] {
    const paths = [...sharing.held.unsaved().keys()];
    return paths.length ? [paragraph(`Not on the disk: ${paths.slice(0, 5).map(strangers).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}. ` +
        "Of these, files that are open here keep their text in the editor, unsaved.", { class: "bad" })] : [];
}

const failed = (message: string) => showNotice("hosting:failed", message);

async function stopSharing(sharing: Hosting): Promise<void> {
    await sharing.held.flush();
    const yes = await askQuestion({
        title: "Stop sharing this folder?", confirm: "Stop sharing", id: "host-stop",
        about: [
            paragraph("This browser stops sending and writing changes. Your files stay as they are."),
            points("The other devices keep their copies and can go on among themselves.",
                "What they change meanwhile reaches this folder if you share it again with the same devices.",
                "Nobody is shut out for good. To do that, unpair all devices or end the session."),
            ...missing(sharing)
        ]
    });
    if (yes && hosting() === sharing) {
        await sharing.stop();
    }
    returnFocus();
}

async function unpairAll(sharing: Hosting): Promise<void> {
    const yes = await askQuestion({
        title: "Unpair all devices?", confirm: "Unpair all devices", id: "host-unpair",
        about: [
            paragraph("Every device that was ever let in is shut out. This folder goes on being shared in a new session, with the same files and nobody in it."),
            points("The other devices are asked to delete their copies. This cannot be forced, and a device that is offline hears of it only when it connects.",
                "Changes on them that have not arrived here are lost.",
                "Each device needs a new invitation to come back."),
            ...missing(sharing)
        ]
    });
    if (yes && hosting() === sharing) {
        try {
            await sharing.connected();
            await sharing.unpair();
        } catch (error) {
            console.warn("Could not unpair the devices:", (error as { code?: string } | null)?.code ?? describeError(error));
            failed(hosting() === sharing ? "The devices were not unpaired, because the relay server could not be reached. The folder is still shared with them." :
                "The devices are shut out, but sharing could not go on. The folder is no longer shared.");
        }
    }
    returnFocus();
}

async function endForGood(sharing: Hosting): Promise<void> {
    const question = (lose: boolean) => askQuestion({
        title: lose ? "End it although texts are not on the disk?" : "End this session for good?", confirm: lose ? "End and lose these texts" : "End for good", id: "host-end", danger: true,
        about: lose ? [
            paragraph("These texts could not be written to the disk. They are deleted with the session."), ...missing(sharing)
        ] : [
            paragraph("Nobody can use this session any more, and this folder is no longer shared. Your files stay as they are."),
            points("The other devices are asked to delete their copies. This cannot be forced, and a device that is offline hears of it only when it connects.",
                "Changes on them that have not arrived here are lost.",
                "This browser forgets the session. You can share the folder again, with new invitations."),
            paragraph("This cannot be undone."), ...missing(sharing)
        ]
    });
    let lose = false;
    while (hosting() === sharing && await question(lose) && hosting() === sharing) {
        try {
            await sharing.connected();
            await sharing.endForGood(lose);
            break;
        } catch (error) {
            const { code } = (error ?? {}) as { code?: string };
            if (code === "unsaved" && hosting() === sharing) {
                lose = true;
                continue;
            }
            console.warn("Could not end the session:", code ?? describeError(error));
            failed(code === "unsaved" ? "The session has ended, but its last changes could not be written to the disk. They are written if you share the folder once more." :
                "The session was not ended, because the relay server could not be reached. The folder is still shared.");
            break;
        }
    }
    returnFocus();
}
