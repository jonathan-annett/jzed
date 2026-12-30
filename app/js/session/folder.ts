/**
 * What the holder tells about its folder beyond the shared files, and what can be
 * asked of it (the session protocol, sections 5.6 to 5.9): the list of all files,
 * opening one of them, and what has reached the disk.
 *
 * All of it is an addition that the holder announces (`features.ts`). The names
 * stay announced when the holder goes back to an older version, so nothing here
 * waits without a limit. And all of it is a stranger's: it is checked here.
 */
import type * as Y from "yjs";
import { toBase64Url, utf8 } from "./crypto.ts";
import type { SharedDocument } from "./document.ts";
import type { Environment } from "./environment.ts";
import { SessionError } from "./errors.ts";
import type { Emitter } from "./events.ts";
import type { SessionEvents } from "./session_events.ts";
import { label, pathProblem } from "./untrusted.ts";

/** What the holder keeps to; more is not used, whatever it sends */
export const MAX_LISTED = 10_000;
export const MAX_LISTED_CHARACTERS = 1_000_000;
/** So many entries are looked at in all, to find those that can be used */
const MOST_ENTRIES = 2 * MAX_LISTED;
/** Requests that wait in the session, of all devices together. More are refused by the holder */
export const MAX_REQUESTS = 20;
export const OPEN_WITHIN = 15_000;
const LONGEST_REASON = 200;

export interface ListedFile {
    path: string;
    /** In bytes, when the holder last looked. Null if it did not say */
    size: number | null;
    /** A guess of the holder's from name and size. Only opening the file settles it */
    kind: "text" | "binary" | "large";
}

export interface FolderList {
    /** Sorted by path */
    files: readonly ListedFile[];
    /** The folder has more files than these */
    cut: boolean;
    /** Entries that are left out, for their path or their form */
    refused: number;
}

const REFUSALS = ["bad-request", "bad-path", "skipped", "not-found", "not-text", "too-large", "no-permission", "busy", "limit", "failed"] as const;
export type OpenRefusal = typeof REFUSALS[number];

export type OpenOutcome =
    /** Its text is in the session now */
    | "opened"
    /** The holder is not there, so nothing was asked */
    | "away"
    /** Nothing came within the time. The holder may be busy, or too old to know requests */
    | "no-answer"
    | "ended"
    | OpenRefusal;

/** Whether text can reach the holder's disk: see 5.9 */
export type DiskState = "writable" | "lapsed" | "copy" | "none";
const DISK_STATES: readonly unknown[] = ["writable", "lapsed", "copy", "none"] satisfies DiskState[];

const FAILURES = ["no-permission", "missing", "too-large", "not-text", "error"] as const;
export type Receipt =
    /** The disk had the text with this hash. It says nothing about any other text */
    | { state: "written"; hash: string }
    | { state: "pending" }
    /** `message` is from the other side: text only */
    | { state: "failed"; code: typeof FAILURES[number]; message: string };

export interface FolderOptions {
    env: Environment;
    doc: Y.Doc;
    events: Emitter<SessionEvents>;
    files: SharedDocument;
    /** Whether the holder is there and has been heard */
    reachesHolder: () => boolean;
}

export class SharedFolder {
    private readonly meta: Y.Map<unknown>;
    private readonly parts: Y.Map<unknown>;
    private readonly requests: Y.Map<unknown>;
    private readonly answers: Y.Map<unknown>;
    private readonly receipts: Y.Map<unknown>;
    private read: { list: FolderList; byPath: ReadonlyMap<string, ListedFile> } | null = null;
    private readonly opening = new Map<string, Promise<OpenOutcome>>();
    /** What ends the requests that wait */
    private readonly waiting = new Set<(outcome: OpenOutcome) => void>();
    private ended = false;

    constructor(private readonly options: FolderOptions) {
        const { doc } = options;
        this.meta = doc.getMap("meta");
        this.parts = doc.getMap("list");
        this.requests = doc.getMap("requests");
        this.answers = doc.getMap("answers");
        this.receipts = doc.getMap("disk");
        this.meta.observe(this.onMeta);
        this.parts.observe(this.onList);
        this.receipts.observe(this.onReceipts);
    }

    /** Whether a change of the document concerns nothing but what is kept here */
    owns(type: unknown): boolean {
        return type === this.parts || type === this.requests || type === this.answers || type === this.receipts;
    }

    // ---- the list ------------------------------------------------------------------

    /**
     * Asks the holder to share the names and sizes of all its files, and to keep
     * them up to date. It stays asked for in this session. False if the holder has
     * not said that it can.
     */
    requestList(): boolean {
        if (this.ended || !this.options.files.features.has("file-list")) {
            return false;
        }
        if (this.meta.get("listFiles") !== true) {
            this.options.doc.transact(() => this.meta.set("listFiles", true), this.options.files.origin);
        }
        return true;
    }

    /** All files of the folder, shared or not, or null if no list has come */
    list(): FolderList | null {
        return this.known()?.list ?? null;
    }

    /** Null for a path that the list does not have */
    listed(path: string): ListedFile | null {
        return this.known()?.byPath.get(path) ?? null;
    }

    private known() {
        const info = this.meta.get("listInfo");
        if (!this.options.files.features.has("file-list") || typeof info !== "object" || info === null) {
            return null;
        }
        return this.read ??= this.readList((info as { cut?: unknown }).cut === true);
    }

    private readList(cut: boolean) {
        const byPath = new Map<string, ListedFile>();
        let refused = 0, looked = 0, characters = 0;
        reading: for (const part of this.parts.values()) {
            if (!Array.isArray(part)) {
                refused++;
                continue;
            }
            for (const entry of part as unknown[]) {
                if (++looked > MOST_ENTRIES || byPath.size === MAX_LISTED) {
                    cut = true;
                    break reading;
                }
                const [path, size, kind] = Array.isArray(entry) ? entry as unknown[] : [];
                if (pathProblem(path) || byPath.has(path as string)) {
                    refused++;
                    continue;
                }
                characters += (path as string).length;
                if (characters > MAX_LISTED_CHARACTERS) {
                    cut = true;
                    break reading;
                }
                byPath.set(path as string, {
                    path: path as string,
                    size: Number.isSafeInteger(size) && size as number >= 0 ? size as number : null,
                    kind: kind === "binary" || kind === "large" ? kind : "text"
                });
            }
        }
        const files = [...byPath.values()].sort((a, b) => a.path < b.path ? -1 : 1);
        return { list: { files, cut, refused }, byPath };
    }

    // ---- opening ---------------------------------------------------------------------

    /**
     * Asks the holder to share a file of the list. Never rejects for what the
     * holder does or does not do; asking twice for one path is asking once.
     */
    open(path: string, within = OPEN_WITHIN): Promise<OpenOutcome> {
        const { files, reachesHolder } = this.options;
        if (this.ended) {
            return Promise.resolve("ended");
        }
        if (files.has(path)) {
            return Promise.resolve("opened");
        }
        if (!files.features.has("open-request") || !this.listed(path)) {
            return Promise.reject(new SessionError("no-such-file", "The holder has not offered this file", label(path)));
        }
        if (!reachesHolder()) {
            return Promise.resolve("away");
        }
        let opening = this.opening.get(path);
        if (!opening) {
            // Those of other devices count, too
            if (this.requests.size >= MAX_REQUESTS) {
                return Promise.resolve("busy");
            }
            opening = this.ask(path, within).finally(() => this.opening.delete(path));
            this.opening.set(path, opening);
        }
        return opening;
    }

    private ask(path: string, within: number): Promise<OpenOutcome> {
        const { env, doc, files } = this.options;
        const id = toBase64Url(env.crypto.getRandomValues(new Uint8Array(16)));
        return new Promise((resolve) => {
            const look = () => {
                const answer = this.answers.get(id);
                if (answer === undefined) {
                    return;
                }
                const { ok, reason } = (answer ?? {}) as { ok?: unknown; reason?: unknown };
                if (ok !== true) {
                    done(REFUSALS.find((known) => known === reason) ?? "failed");
                } else if (files.has(path)) {
                    done("opened");
                }
                // Else the text may be on its way: the limit still holds
            };
            const done = (outcome: OpenOutcome) => {
                env.clearTimeout(timer);
                this.answers.unobserve(look);
                stopFiles();
                this.waiting.delete(done);
                if (this.requests.has(id)) {
                    // Withdrawn, so that nobody acts on it later
                    doc.transact(() => this.requests.delete(id), files.origin);
                }
                resolve(outcome);
            };
            // Shared for another reason after all, such as another device's request
            const timer = env.setTimeout(() => done(files.has(path) ? "opened" : "no-answer"), within);
            const stopFiles = this.options.events.on("files", look);
            this.answers.observe(look);
            this.waiting.add(done);
            doc.transact(() => this.requests.set(id, { op: "open", path }), files.origin);
        });
    }

    // ---- the disk --------------------------------------------------------------------

    /** Null: the holder does not say */
    diskState(): DiskState | null {
        const state = this.meta.get("diskState");
        return this.options.files.features.has("disk-receipts") && DISK_STATES.includes(state) ? state as DiskState : null;
    }

    /** What was last known of a shared file on the holder's disk, or null */
    receipt(path: string): Receipt | null {
        const { files } = this.options;
        return files.features.has("disk-receipts") && files.has(path) ? readReceipt(this.receipts.get(path)) : null;
    }

    /** Shared files whose text the holder could not write */
    failures(): string[] {
        return this.options.files.features.has("disk-receipts") ?
            [...this.receipts.keys()].filter((path) => this.receipt(path)?.state === "failed").sort() : [];
    }

    /** Of the text that a file has now, in the form that a receipt has it. Compare it only while the text is the same */
    async hash(path: string): Promise<string> {
        const text = utf8(this.options.files.read(path));
        return toBase64Url(new Uint8Array(await this.options.env.crypto.subtle.digest("SHA-256", text)));
    }

    /** Called before the connection closes, so that the withdrawals are still sent */
    end() {
        this.ended = true;
        this.waiting.forEach((done) => done("ended"));
        this.meta.unobserve(this.onMeta);
        this.parts.unobserve(this.onList);
        this.receipts.unobserve(this.onReceipts);
    }

    private readonly onMeta = ({ keysChanged }: Y.YMapEvent<unknown>) => {
        // Without the features there may be a list that was hidden until now, or the other way round
        if (["listInfo", "features", "protocol"].some((key) => keysChanged.has(key))) {
            this.onList();
        }
        if (["diskState", "features", "protocol"].some((key) => keysChanged.has(key))) {
            this.options.events.emit("disk", null);
        }
    };

    private readonly onList = () => {
        this.read = null;
        this.options.events.emit("list", null);
    };

    private readonly onReceipts = () => this.options.events.emit("disk", null);
}

function readReceipt(value: unknown): Receipt | null {
    const { state, hash, code, message } = (value ?? {}) as Record<string, unknown>;
    switch (state) {
        case "written":
            return typeof hash === "string" && /^[A-Za-z0-9_-]{43}$/.test(hash) ? { state, hash } : null;
        case "pending":
            return { state };
        case "failed":
            return { state, code: FAILURES.find((known) => known === code) ?? "error", message: label(message, LONGEST_REASON) };
        default:
            return null;
    }
}
