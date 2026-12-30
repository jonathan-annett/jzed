/**
 * What the user is told about the state of an open shared session. Only what is
 * known: "on disk" needs a receipt from the computer that has the files, for the
 * very text that is here (`session_disk.ts`). Without that nothing here says so.
 *
 * No page and no library, so that it can be tested alone.
 */
import type { ConnectionState, EndReason, ParticipantKind, Receipt, Session } from "../session/index.ts";
import type { OnDisk } from "./session_disk.ts";

export const ENDED: Record<EndReason, string> = {
    left: "This session was closed.",
    forgotten: "This session was forgotten in this browser, with the copy of its files.",
    revoked: "This session was ended from the other side. The copy of its files in this browser was deleted, " +
        "including changes that had not been sent."
};

const ENDED_LABEL: Record<EndReason, string> = {
    left: "Session closed", forgotten: "Session forgotten", revoked: "Session ended by the other side"
};

/** In the place of a name that a device did not give, or that has nothing in it to be shown */
export const UNNAMED = "Unnamed device";

/** One of those who are here. The name and the path are a stranger's text, except one's own */
export interface Person {
    name: string;
    kind: ParticipantKind | null;
    /** Path of the file that is open there, if the session has or lists it */
    file: string | null;
    you: boolean;
    /** Says that it is the computer with the files */
    holder: boolean;
}

type Company = Pick<Session, "state" | "participants" | "device"> & {
    awareness: Pick<Session["awareness"], "peers" | "own">;
    files: Pick<Session["files"], "has">;
    folder: Pick<Session["folder"], "listed">;
};

/** Everybody who is here as far as presence and names tell, this side first and then the computer with the files */
export function whoIsHere({ state, participants, device, awareness, files, folder }: Company): Person[] {
    const known = (file: string | null) => file !== null && (files.has(file) || folder.listed(file)) ? file : null;
    const { own } = awareness;
    const people: Person[] = own ? [{ name: own.name || UNNAMED, kind: own.kind, file: known(own.file), you: true, holder: false }] : [];
    if (state === "ended") {
        return people;
    }
    const peers = new Map(awareness.peers.map((peer) => [peer.clientId, peer]));
    const others = participants.map(({ clientId, role }): Person => {
        const peer = peers.get(clientId);
        peers.delete(clientId);
        const holder = role === "desktop";
        return { name: peer?.name || holder && device || UNNAMED, kind: peer?.kind ?? null, file: known(peer?.file ?? null), you: false, holder };
    });
    // Those whose presence is late
    for (const { name, kind, file } of peers.values()) {
        others.push({ name: name || UNNAMED, kind, file: known(file), you: false, holder: false });
    }
    return [...people, ...others.sort((a, b) => Number(b.holder) - Number(a.holder))];
}

/** What is known about a session at a moment */
export interface Known {
    state: ConnectionState;
    /** The computer with the files is there */
    holder: boolean;
    /** Some other device is there */
    others: boolean;
    /** Something was changed here that may not have been sent */
    unsent: boolean;
    /** The library said that the session is too large */
    tooLarge: boolean;
    ended: EndReason | null;
    /** The holder can bring in a new device however large the session is */
    joinable?: boolean;
    /** Absent if the holder does not report about its disk */
    disk?: OnDisk | undefined;
}

export interface Status {
    tone: "good" | "wait" | "bad";
    /** A few words for the bar */
    label: string;
    detail: string;
}

/** Another device answered, and one is there now: what is changed here is sent to it at once */
export const reaches = ({ state, holder, others }: Pick<Known, "state" | "holder" | "others">) => state === "synced" && (holder || others);

const KEPT = "Changes that you make are kept in this browser";

const NOT_WRITTEN: Record<Extract<Receipt, { state: "failed" }>["code"], string> = {
    "no-permission": "It may not write to its folder.",
    missing: "Another program has deleted the file there.",
    "too-large": "The file is too large.",
    "not-text": "The file there is no longer a text file.",
    error: "Something went wrong there."
};

/** The holder is there, and gets every change */
function describeDisk({ folder, file, failed }: OnDisk): Status {
    if (folder === "lapsed") {
        return {
            tone: "bad", label: "Not on disk \u00b7 no access",
            detail: "Changes go to the other computer at once, but it may not write to its folder at the moment. " +
                "Somebody has to press \"Allow access\" there. The changes are written after that."
        };
    }
    if (folder === "copy" || folder === "none") {
        return {
            tone: "wait", label: "Shared \u00b7 not written to a disk",
            detail: "Changes go to the other computer at once. " + (folder === "copy" ?
                "It shares a copy of files that were loaded into it, and never writes to the files themselves." :
                "It has no folder open for this session, so there are no files that it could write to.")
        };
    }
    const status = ((): Status => {
        if (file === "written") {
            return { tone: "good", label: "On disk", detail: "The other computer has written this file to its disk, with the text that it has here now." };
        }
        if (file === "unknown") {
            return {
                tone: "good", label: "Shared \u00b7 not confirmed on disk",
                detail: "Changes go to the other computer at once. It has not reported that it has written this file with the text that it has here now."
            };
        }
        if (file === null) {
            return { tone: "good", label: "Shared", detail: "Changes go to the other computer at once. For a shared file that is open, this shows when it is on the disk there." };
        }
        return file.state === "pending" ? {
            tone: "good", label: "Shared \u00b7 not on disk yet",
            detail: "Changes go to the other computer at once. It has not written the last ones to this file yet."
        } : {
            tone: "bad", label: "Not on disk",
            detail: "The other computer has this text, but could not write it to the file. " + NOT_WRITTEN[file.code] +
                (file.message ? " It says: \u201c" + file.message + "\u201d" : "")
        };
    })();
    if (failed.length) {
        if (status.tone !== "bad") {
            status.label += ` \u00b7 ${failed.length} other file${failed.length > 1 ? "s" : ""} not on disk`;
            status.tone = "bad";
        }
        status.detail += " Other files that it could not write: " + failed.slice(0, 5).join(", ") + (failed.length > 5 ? " and more." : ".");
    }
    return status;
}

export function describeStatus(known: Known): Status {
    const { state, holder, unsent, tooLarge, ended, joinable, disk } = known;
    if (state === "ended" || ended) {
        const reason = ended ?? "left";
        return { tone: "bad", label: ENDED_LABEL[reason], detail: ENDED[reason] };
    }
    if (tooLarge) {
        return {
            tone: "bad", label: "Session too large",
            detail: (joinable ? "A change was too large to be sent, so it may not reach the other devices. " :
                "This session is so large that changes may not reach the other devices, and no other device may be able to join it. ") + KEPT + "."
        };
    }
    if (reaches(known)) {
        if (holder && disk) {
            return describeDisk(disk);
        }
        return holder ? {
            tone: "good", label: "Shared",
            detail: "Changes go to the other computer at once. It does not report when it has written them to its files."
        } : {
            tone: "wait", label: "Shared \u00b7 other computer away",
            detail: "Changes go to another device in this session. The computer with the files is not connected. " +
                "Changes are kept and will reach the files when it returns."
        };
    }
    const connected = state === "syncing" || state === "synced";
    const why = !connected ? "not connected" : holder ? "waiting for an answer" : "other computer away";
    return {
        tone: "wait",
        label: unsent ? "Not sent \u00b7 " + why : why[0]!.toUpperCase() + why.slice(1),
        detail: (unsent ? "Some changes made here may not have been sent yet. " : "") + (
            !connected ? "There is no connection. " + KEPT + " and are sent when the connection is back. They reach the files when the computer that has them is there, too." :
                holder ? "The other computer is there, but has not answered yet. " + KEPT + " until then." :
                    "The computer with the files is not connected. " + KEPT + " and will reach the files when it returns.")
    };
}

/** A connection can be dead for this long before it is noticed (`provider.ts`) */
const MAY_BE_LOST = 60_000;

/** Follows an open session. `changed` is called when there may be something new to say */
export class SessionWatch {
    private unsent = false;
    private tooLarge = false;
    private ended: EndReason | null = null;
    /** When something was last changed here */
    private edited = -Infinity;
    private reached: boolean;

    constructor(
        private readonly session: Pick<Session, "state" | "holderPresent" | "participants" | "on"> & { files?: Pick<Session["files"], "features"> }, private readonly changed: () => void,
        private readonly env: { now(): number; online(): boolean } = { now: () => Date.now(), online: () => navigator.onLine },
        private readonly disk?: () => OnDisk | undefined
    ) {
        this.reached = this.reaches();
        session.on("state", () => this.look());
        session.on("participants", () => this.look());
        session.on("files", ({ local }) => {
            // Undo is `local` as well
            if (local) {
                this.edited = env.now();
                this.unsent ||= !this.reaches();
                this.look();
            }
        });
        session.on("error", ({ code }) => {
            if (code === "session-too-large") {
                this.tooLarge = true;
                changed();
            }
        });
        session.on("features", () => {
            // Said before it was known what the holder can do
            this.tooLarge &&= !this.joinable;
            changed();
        });
        session.on("ended", (reason) => {
            this.ended = reason;
            changed();
        });
    }

    /** Also for the page to call when it goes offline or online */
    look(): void {
        const reached = this.reaches();
        if (reached) {
            // The exchange with whoever came has brought both sides together
            this.unsent = false;
        } else if (this.reached && this.env.now() - this.edited < MAY_BE_LOST) {
            this.unsent = true;
        }
        this.reached = reached;
        this.changed();
    }

    private get state(): ConnectionState {
        const { state } = this.session;
        // The library takes up to a minute to notice, the browser often none
        return state !== "ended" && !this.env.online() ? "offline" : state;
    }

    private get joinable(): boolean {
        return !!this.session.files?.features.has("split-sync");
    }

    private get others(): boolean {
        return this.session.participants.length > 0;
    }

    private reaches(): boolean {
        return reaches({ state: this.state, holder: this.session.holderPresent, others: this.others });
    }

    get status(): Status {
        return describeStatus({
            state: this.state, holder: this.session.holderPresent, others: this.others,
            unsent: this.unsent, tooLarge: this.tooLarge, ended: this.ended, joinable: this.joinable, disk: this.disk?.()
        });
    }
}
