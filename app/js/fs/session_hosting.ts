/**
 * Sharing the open folder: starts and ends it, and joins the held session to the
 * editor. THE ONE PLACE that loads the holder's library, when the user has turned
 * the preference on and uses it (`unit/session_host_reach.test.ts`).
 *
 * Open documents. The library is what writes shared files. Two writers of one file
 * would work against each other, so while a folder is shared, each open document
 * whose file is in the session is bound to the shared text, as in a joined session
 * (`session_live.ts`). `openLive` of the folder's file system says so to the
 * session manager; it is there only as long as this lasts. When it ends, each goes
 * on as an ordinary document with the text that it has.
 */
import type { FsPath, FileSystemBackend } from "../../types/fs";
import type { ZedEventName } from "../../types/events";
import { relayFor } from "../../deployment.ts";
import options from "../lib/options.js";
import { clearNotice, describeError, showNotice } from "../lib/notices.js";
import { hiddenInForce, isUsable } from "../preferences/schema.ts";
import type { HeldSession, HeldSummary, HoldingEnd, HostNotice, SessionHost } from "../session/host.ts";
import { FsError } from "./fs_error.ts";
import { LocalFs } from "./local.ts";
import { folderId, getFolder } from "./local_folders.ts";
import { SESSION_NAME } from "./session_address.ts";
import { SessionCursors } from "./session_cursors.ts";
import { heldSessionsKept, HOST_PREFERENCE, isShareable, markHeldSessions } from "./session_host_rules.ts";
import { HIDDEN_CHANGED, hostingEnd, noticeText, takenOutText } from "./session_host_status.ts";
import { LiveDocument, type LiveTrouble } from "./session_live.ts";
import { deviceName } from "./session_project.ts";

export type { CodeAnswer, HoldingEnd, HostNotice, Invitation, InvitationOutcome, Unsaved } from "../session/host.ts";

type Library = typeof import("../session/host.ts") & typeof import("./session_host_folder.ts");

let library: Promise<Library> | null = null;

/** The one place. Loaded once, however often this is called */
function loadLibrary(): Promise<Library> {
    library ??= Promise.all([import("../session/host.ts"), import("./session_host_folder.ts")]).then(([host, folder]) => ({ ...host, ...folder }));
    library.catch(() => library = null);
    return library;
}

let host: Promise<SessionHost> | null = null;

function sessionHost(): Promise<SessionHost> {
    host ??= loadLibrary().then(({ SessionHost, IndexedDbHostStorage }) => {
        const relay = relayFor(location.origin);
        if (!relay) {
            throw Object.assign(new Error("No relay for this address"), { code: "no-relay" });
        }
        return new SessionHost({ relay, storage: new IndexedDbHostStorage() });
    });
    host.catch(() => host = null);
    return host;
}

/** Only what the user has set, in their own configuration */
export const hostingTurnedOn = () => zed.getService("config").getPreferenceSources(HOST_PREFERENCE).user === true;

/** The files hidden from guests, by what the user has set now. Of the user only, as above */
export const hiddenNow = () => hiddenInForce(zed.getService("config").getPreferenceSources("hostHiddenFiles").user);

/** Of the user only: a project does not say who this is */
function ownName(): string {
    const { user } = zed.getService("config").getPreferenceSources(SESSION_NAME);
    return typeof user === "string" && isUsable(SESSION_NAME, user) ? user : deviceName();
}

const plain = (text: string) => text.replace(/\r\n|\r/g, "\n");

const project = () => options.get("url") ?? "";

/** How long a connection may take before something that needs it gives up */
const CONNECT_WITHIN = 20_000;
/** What is not on the disk after this is said not to be */
const PENDING_AFTER = 1_500;
const LOOK_EVERY = 500;
const MOST_NOTICES = 50;

/** The open folder while it is shared */
export class Hosting {
    held!: HeldSession;
    /** What the library had to say, the newest first */
    notices: string[] = [];
    pending = false;
    tooLarge = false;
    private readonly listeners = new Set<() => void>();
    private readonly live = new Set<LiveDocument>();
    /** Documents that were let go: the shared text at that moment, and what became of it */
    private readonly loose = new Map<FsPath, { from: string; last(): string }>();
    private readonly over = new AbortController();
    private readonly undo: (() => void)[] = [];
    private cursors: SessionCursors | null = null;
    /** Since when something is not on the disk */
    private waiting: number | null = null;
    private binding = false;
    /** The file that is being bound, whose shared text has just been brought up to date */
    private ready: FsPath | null = null;
    private bindAgain = false;
    private relisting: ReturnType<typeof setTimeout> | undefined;
    private told = 0;
    /** A new session takes the place of the one that ends */
    private switching = false;

    /** `hidden`: what the folder was fitted with. It does not change while this lasts */
    constructor(
        private readonly library: Library, private readonly host: SessionHost, private readonly fs: FileSystemBackend,
        readonly hidden: ReturnType<typeof hiddenNow>, private readonly ended: (reason: HoldingEnd) => void
    ) {}

    // ---- beginning and end ------------------------------------------------------------------

    /** Once, when the first session is held */
    begin(held: HeldSession): void {
        const { fs } = this;
        const { signal } = this.over;
        const because = "is not possible while the folder is shared, as the other devices would not hear of it. Stop sharing first.";
        fs.refuses = { delete: "Deleting a file " + because, rename: "Renaming a file " + because };
        fs.openLive = (path, document, view) => {
            // At any other time the shared text may be older than the document
            if (path !== this.ready || this.held.state === "ended" || !this.held.files.has(path.slice(1))) {
                return null;
            }
            this.ready = null;
            const live: LiveDocument = new LiveDocument(path, document, view, {
                textEdits: this.library.textEdits, wellFormed: this.library.wellFormed, undoManager: this.library.undoManager,
                text: (path) => this.held.files.text(path.slice(1)),
                origin: this.held.files.origin,
                ours: (_path, change) => change(),
                mayChange: () => true,
                answered: () => true,
                keep: (path, text) => this.kept.set(path, text),
                report: (trouble) => this.onTrouble(trouble),
                released: () => this.live.delete(live)
            });
            this.live.add(live);
            return live;
        };
        const eventbus = zed.getService("eventbus");
        const listen = (name: ZedEventName, listener: () => void) => {
            // Told before the editor or the file is what it is about to be
            const later = () => void setTimeout(listener);
            eventbus.on(name, later);
            this.undo.push(() => eventbus.removeListener(name, later));
        };
        for (const name of ["switchsession", "splitswitched", "newsession", "sessionsaved", "newfilecreated"] as const) {
            listen(name, () => this.look());
        }
        // The user has turned it off, or another project takes the page
        listen("configchanged", () => {
            if (!hostingTurnedOn()) {
                void this.stop();
            }
            this.stopIfHiddenChanged();
        });
        listen("urlchanged", () => void this.stop());
        window.addEventListener("online", () => this.held.reconnectNow(), { signal });
        document.addEventListener("visibilitychange", () => {
            if (document.hidden) {
                void this.held.flush();
            } else {
                this.held.reconnectNow();
            }
        }, { signal });
        window.addEventListener("beforeunload", (event) => {
            if (!this.held.saved) {
                void this.held.flush();
                event.preventDefault();
                event.returnValue = "";
            }
        }, { signal });
        window.addEventListener("pagehide", () => {
            this.keepUnwritten();
            void this.stop();
        }, { signal });
        const timer = setInterval(() => this.watchDisk(), LOOK_EVERY);
        this.undo.push(() => clearInterval(timer));
        this.attach(held);
    }

    private attach(held: HeldSession): void {
        this.held = held;
        this.pending = this.tooLarge = false;
        this.waiting = null;
        const changed = () => this.changed();
        for (const name of ["state", "participants", "peers", "unsaved", "disk"] as const) {
            held.on(name, changed);
        }
        held.on("notice", (notice) => this.note(notice));
        held.on("error", ({ code }) => {
            if (code === "session-too-large") {
                this.tooLarge = true;
                this.changed();
            } else if (code === "storage") {
                showNotice("hosting:storage", "The state of the shared session could not be stored in this browser. The files on the disk are not affected.");
            } else if (code === "not-deleted") {
                showNotice("hosting:storage", "What this browser keeps of the session could not be deleted. Forget it in the list \u201cShared sessions\u201d.");
            }
        });
        held.on("files", (change) => {
            // Copied, as one that ends leaves. That a guest gave a file another name is no reason to follow: the old one stays on the disk
            [...this.live].forEach((live) => live.filesChanged({ ...change, renamed: null }));
            if (change.added.length) {
                this.look();
                this.listSoon(change.added);
            }
        });
        held.on("ended", (reason) => {
            this.cursors?.dispose();
            this.cursors = null;
            this.release();
            if (!this.switching) {
                this.finish(reason);
            }
        });
        this.cursors = new SessionCursors(held, ownName);
        this.look();
        this.tellTakenOut(held);
        this.changed();
        // It may have been changed while this was beginning
        this.stopIfHiddenChanged();
    }

    /**
     * What is hidden is fixed for as long as this lasts. So another setting ends it:
     * nothing that is hidden now stays open to anybody, and nothing is shown that was not.
     */
    private stopIfHiddenChanged(): void {
        if (!this.over.signal.aborted && hostingTurnedOn() && hiddenNow().expression !== this.hidden.expression) {
            showNotice("hosting:ended", HIDDEN_CHANGED);
            void this.stop();
        }
    }

    private tellTakenOut(held: HeldSession): void {
        if (!held.takenOut.length) {
            return;
        }
        for (const { path, unwritten, base } of held.takenOut) {
            if (unwritten !== null) {
                this.fs.recovery?.keep("/" + path, unwritten, base);
            }
        }
        const text = takenOutText(held.takenOut);
        this.notices = [text, ...this.notices];
        showNotice("hosting:hidden", text, undefined, "info");
    }

    /**
     * Before the session is closed: what is typed from now on does not go into it any
     * more. It would be in the copy that is kept, but not on the disk, and the next
     * time the two would seem to have changed at the same place.
     */
    private letGo(): void {
        for (const live of [...this.live]) {
            if (live.state === "live") {
                const shared = this.held.files.text(live.path.slice(1));
                this.loose.set(live.path, { from: shared.toString(), last: () => shared.toString() });
            } else {
                // It was just taken out of the session, so nothing is known of its file
                this.loose.set(live.path, { from: "", last: () => "" });
            }
            live.release();
        }
    }

    /** The documents become ordinary ones, with the text that they have */
    private release(): void {
        const manager = zed.getService("session_manager");
        for (const live of [...this.live]) {
            const text = manager.getSession(live.path)?.getValue() ?? "";
            this.loose.set(live.path, { from: this.held.baseOf(live.path.slice(1)) ?? text, last: () => text });
            live.release();
        }
        for (const [path, { from, last }] of this.loose) {
            const base = this.held.baseOf(path.slice(1));
            // If all of the session has reached the disk, the document was made from a text that led to
            // the one there, and what others have changed since comes in as any change of the file.
            // Otherwise only the older text is there, and the document is unsaved
            void manager.unbind(path, base !== undefined && plain(base) === plain(last()) ? from : base)
                .catch((error: unknown) => console.error("Could not go on with a file:", describeError(error)));
        }
        this.loose.clear();
    }

    /** It was not closed after all */
    private async takeBack(): Promise<void> {
        await this.held.flush();
        this.release();
        this.look();
    }

    private finish(reason: HoldingEnd): void {
        this.over.abort();
        this.undo.splice(0).forEach((undo) => undo());
        clearTimeout(this.relisting);
        delete this.fs.openLive;
        delete this.fs.refuses;
        this.ended(reason);
        this.changed();
    }

    // ---- documents ---------------------------------------------------------------------------

    /** Texts that a live document gave up, until it says why */
    private readonly kept = new Map<FsPath, string>();

    private onTrouble(trouble: LiveTrouble): void {
        const { path } = trouble;
        const text = this.kept.get(path);
        this.kept.delete(path);
        const manager = zed.getService("session_manager");
        if (trouble.kind === "removed") {
            // Not inside the change that it was found in
            setTimeout(() => {
                if (manager.getSession(path)?.live?.state === "removed") {
                    showNotice("hosting:removed:" + path, `A guest took ${path} out of the session. The file and your text stay.`, undefined, "info");
                    void manager.unbind(path, undefined);
                }
            });
        } else if (trouble.kind === "replaced" && text !== undefined) {
            // Nothing that was typed here goes away without a copy
            manager.backup(path, text).then((copy) => {
                showNotice("hosting:replaced:" + path, `${path} was changed on another device at the same place. Your text is in ${copy}.`, undefined, "info");
            }).catch((error: unknown) => {
                this.fs.recovery?.keep(path, text, undefined);
                showNotice("hosting:replaced:" + path, `${path} was changed on another device at the same place. Your text could not be written beside it (` +
                    describeError(error) + "). It is kept in this browser and offered when the folder is opened again.");
            });
        }
    }

    /** Shares what is open here, binds it, and tells the others what is shown */
    private look(): void {
        const shown = zed.getService("editor").getActiveSession()?.filename ?? "";
        this.held.show(shown.startsWith("/") ? shown.slice(1) : null);
        this.changed();
        if (this.binding) {
            this.bindAgain = true;
            return;
        }
        this.binding = true;
        void this.bindOpen().catch((error: unknown) => console.error("Could not share the open files:", describeError(error))).then(() => {
            this.binding = false;
            if (this.bindAgain && !this.over.signal.aborted) {
                this.bindAgain = false;
                this.look();
            }
        });
    }

    private async bindOpen(): Promise<void> {
        const manager = zed.getService("session_manager");
        for (const [path, session] of Object.entries(manager.getSessions())) {
            const { held } = this;
            if (session.live || session.dontPersist || session.readOnly || session.newFile || session.conflict || !path.startsWith("/")) {
                continue;
            }
            try {
                await manager.bind(path, async () => {
                    await held.open(path.slice(1));
                    if (this.held === held && !this.over.signal.aborted) {
                        this.ready = path;
                    }
                });
            } catch {
                // Closed, too large or no text: it stays an ordinary file, which only this side has
            }
            this.ready = null;
        }
    }

    /** What the page takes with it if it goes now is offered when the folder is opened again */
    private keepUnwritten(): void {
        const manager = zed.getService("session_manager");
        for (const { path, state } of this.live) {
            const text = manager.getSession(path)?.getValue();
            const base = this.held.baseOf(path.slice(1));
            if (state === "live" && text !== undefined && (base === undefined || plain(text) !== plain(base))) {
                this.fs.recovery?.keep(path, text, base);
            }
        }
    }

    /** New files of others belong in the list of files */
    private listSoon(added: string[]): void {
        const goto = zed.getService("goto");
        const known = new Set(goto.getFileCache());
        if (added.some((path) => !known.has("/" + path))) {
            clearTimeout(this.relisting);
            // They are written after a moment
            this.relisting = setTimeout(() => void goto.fetchFileList(), 1_500);
        }
    }

    // ---- what is known ---------------------------------------------------------------------------

    /** Tells when there may be something new to say */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private changed(): void {
        this.listeners.forEach((listener) => listener());
    }

    /** Not every change for itself: while somebody types there is always something that is not written yet */
    private watchDisk(): void {
        this.waiting = this.held.saved ? null : this.waiting ?? Date.now();
        const pending = this.waiting !== null && Date.now() - this.waiting > PENDING_AFTER;
        if (pending !== this.pending) {
            this.pending = pending;
            this.changed();
        }
    }

    private note(notice: HostNotice): void {
        const text = noticeText(notice);
        this.notices = [text, ...this.notices].slice(0, MOST_NOTICES);
        this.told++;
        // One for all, or a guest could fill the screen
        showNotice("hosting:notice", text + (this.told > 1 ? ` (${this.told} messages. All are behind \u201cSharing\u201d in the bar.)` : ""), undefined, "info");
        this.changed();
    }

    /** Resolves when there is a connection, or throws `unreachable` */
    async connected(): Promise<void> {
        const { held } = this;
        const there = () => held.state === "syncing" || held.state === "synced";
        if (!there()) {
            await new Promise<void>((resolve, reject) => {
                const fail = () => {
                    stop();
                    clearTimeout(timer);
                    reject(Object.assign(new Error("No connection"), { code: "unreachable" }));
                };
                const timer = setTimeout(fail, CONNECT_WITHIN);
                const stop = held.on("state", () => {
                    if (there()) {
                        stop();
                        clearTimeout(timer);
                        resolve();
                    }
                });
                held.on("ended", fail);
            });
        }
    }

    // ---- the three ways to end it -------------------------------------------------------------------

    stop(): Promise<HoldingEnd> {
        this.letGo();
        return this.held.stop();
    }

    /** A new session with the same files, and nobody in it. Throws, and nothing has changed, without a connection */
    async unpair(): Promise<void> {
        this.switching = true;
        const old = this.held;
        this.letGo();
        try {
            const next = await this.host.unpair(old);
            this.switching = false;
            this.attach(next);
        } catch (error) {
            this.switching = false;
            // The old session has ended, and the new one could not begin
            if (await Promise.race([old.closed, Promise.resolve(null)])) {
                this.finish("revoked");
            } else {
                await this.takeBack();
            }
            throw error;
        }
    }

    async endForGood(lose: boolean): Promise<void> {
        if ((await this.held.flush()).length && !lose) {
            throw Object.assign(new Error("Not all is on the disk"), { code: "unsaved" });
        }
        this.letGo();
        try {
            await this.host.revoke(this.held, { lose });
        } catch (error) {
            if (hosting() === this) {
                await this.takeBack();
            }
            throw error;
        }
        await lookForHeld();
    }
}

// ---- the open folder ----------------------------------------------------------------------------------

let current: Hosting | null = null;
let starting = false;

/** The open folder, if it is being shared from this tab */
export const hosting = () => current;

/**
 * Saves every open document. False if one cannot be saved, and the user has been told
 * why; not if somebody goes on typing, since what is typed goes into the shared text.
 */
async function savedAll(): Promise<boolean> {
    const manager = zed.getService("session_manager");
    const saved = await Promise.all(Object.values(manager.getSessions()).map(async (session) => {
        const before = session.savedValue;
        return await manager.saveSession(session) || !session.conflict && session.savedValue !== before;
    }));
    return saved.every(Boolean);
}

async function openFolder(url: string, { hostFolder }: Library, hidden = hiddenNow().expression) {
    const folder = isShareable(url) ? await getFolder(folderId(url)!) : undefined;
    if (!folder) {
        throw new FsError("unsupported", "/", "Only a folder on this device can be shared");
    }
    // Of its own: see session_host_folder.ts. It has no state file and keeps no copies
    const fs = new LocalFs(folder.handle, { state: { read: async () => undefined, write: async () => {} } });
    return { name: folder.name, files: hostFolder(url, fs, undefined, hidden) };
}

/** Whether the engine would refuse the open folder now, for saying so before the user is asked. Creates nothing */
export async function refusedNow(): Promise<boolean> {
    return await (await openFolder(project(), await loadLibrary())).files.refusal() !== null;
}

/** Whether the open folder was shared before, so that the same devices can come back */
export async function sharedBefore(): Promise<boolean> {
    return heldSessionsKept() && (await (await sessionHost()).sessions()).some((held) => held.project === project());
}

/**
 * Begins to share the open folder. `anew`: the last session is ended first, so
 * that nobody who was let in then is let in now. Throws, with a `code`, and then
 * nothing is shared.
 */
export async function startSharing({ anew, onEnd }: { anew: boolean; onEnd(reason: HoldingEnd): void }): Promise<Hosting> {
    if (!hostingTurnedOn()) {
        throw Object.assign(new Error("Sharing folders is turned off"), { code: "turned-off" });
    }
    if (current || starting) {
        throw Object.assign(new Error("The folder is being shared already"), { code: "held-elsewhere" });
    }
    starting = true;
    try {
        const url = project();
        const [library, sessions] = [await loadLibrary(), await sessionHost()];
        // Before anything else: a text that is on the disk cannot be lost by what follows
        if (!await savedAll()) {
            throw Object.assign(new Error("Not all is saved"), { code: "not-saved" });
        }
        const hidden = hiddenNow();
        const { name, files } = await openFolder(url, library, hidden.expression);
        if (anew) {
            for (const { id, project } of await sessions.sessions()) {
                if (project !== url) {
                    continue;
                }
                if ((await sessions.unwritten(id)).length) {
                    throw Object.assign(new Error("Not all of the last session is on the disk"), { code: "unwritten" });
                }
                if (!await sessions.forget(id)) {
                    throw Object.assign(new Error("The last session could not be ended"), { code: "unreachable" });
                }
            }
        }
        markHeldSessions(true);
        const held = await sessions.hold(url, { name, device: deviceName(), folder: files, userName: ownName() });
        clearNotice("hosting:ended");
        const hosting: Hosting = new Hosting(library, sessions, zed.getService("fs"), hidden, (reason) => {
            current = null;
            const message = hostingEnd(reason);
            if (message) {
                showNotice("hosting:ended", message);
            }
            void lookForHeld().catch(() => {});
            onEnd(reason);
        });
        current = hosting;
        hosting.begin(held);
        return hosting;
    } catch (error) {
        await lookForHeld().catch(() => {});
        throw error;
    } finally {
        starting = false;
    }
}

// ---- the sessions that are kept ---------------------------------------------------------------------------

async function lookForHeld(): Promise<HeldSummary[]> {
    const sessions = await (await sessionHost()).sessions();
    markHeldSessions(sessions.length > 0);
    return sessions;
}

export interface KeptHolding {
    /** Of the folder, or empty if this browser no longer knows it */
    name: string;
    created: number;
    /** This tab is sharing it now */
    sharing: boolean;
    unwritten(): Promise<string[]>;
    /** False if the relay could not be reached; with `onlyHere` it is not asked */
    forget(onlyHere: boolean): Promise<boolean>;
}

/** For the list of shared sessions. Loads nothing if no folder was ever shared */
export async function keptHoldings(): Promise<KeptHolding[]> {
    if (!heldSessionsKept()) {
        return [];
    }
    const sessions = await sessionHost();
    return Promise.all((await lookForHeld()).map(async ({ id, project: url, created }) => ({
        name: (await getFolder(folderId(url) ?? "").catch(() => undefined))?.name ?? "", created,
        sharing: current !== null && url === project(),
        unwritten: () => sessions.unwritten(id),
        async forget(onlyHere: boolean) {
            const done = await sessions.forget(id, { onlyHere });
            await lookForHeld();
            return done;
        }
    })));
}
