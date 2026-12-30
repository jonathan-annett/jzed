/**
 * A holder with the additions of aceedit's stages 6 and 7, for tests only, written
 * from their specification (the session protocol, sections 5.6 to 5.9). `SessionHolder` alone is one without them.
 *
 * The disk is an object. Nothing here depends on time: aceedit writes about half a
 * second after the last change, this one when the test calls `save`.
 */
import { createHash } from "node:crypto";
import type { RelayStandIn } from "./relay_room.ts";
import { SessionHolder } from "./session_holder.ts";

export const SYNC_FEATURES = ["split-sync", "mixed-line-breaks", "save-over-1mb", "forget-deletes-copy"];
export const FOLDER_FEATURES = [...SYNC_FEATURES, "file-list", "open-request", "disk-receipts", "disk-watch"];

const SKIPPED = new Set([".git", ".hg", ".svn", "node_modules", "__pycache__", ".venv", ".wrangler", ".ds_store"]);
const BINARY = /\.(png|jpe?g|gif|zip|pdf|gz|key|exe)$/i;
const MAX_TEXT = 1_000_000;
const PARTS = 64;
const plainPath = (path: string) => !!path && path.length <= 1024 && !/[\\\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..");
const skipped = (path: string) => path.split("/").some((part) => SKIPPED.has(part.toLowerCase()));

export const hashOf = (text: string) => createHash("sha256").update(text, "utf8").digest("base64url");

export interface FolderHolderOptions {
    /** What is announced */
    features?: string[];
    /** False: announced long ago, by a newer version than the one that runs now */
    honours?: boolean;
    /** Files that the list may have */
    mostListed?: number;
    diskState?: "writable" | "lapsed" | "copy" | "none";
}

export class FolderHolder extends SessionHolder {
    readonly list = this.doc.getMap<unknown>("list");
    readonly requests = this.doc.getMap<unknown>("requests");
    readonly answers = this.doc.getMap<unknown>("answers");
    readonly disk = this.doc.getMap<unknown>("disk");
    /** The paths of all requests that were answered */
    readonly asked: unknown[] = [];
    /** The most requests that ever waited together */
    mostWaiting = 0;
    /** Requests are left lying until `answerAll` is called */
    slow = false;

    /** The text of each file on the disk, or its size if it is not text */
    readonly folder: Record<string, string | number>;

    constructor(relay: RelayStandIn, folder: Record<string, string | number>, readonly options: FolderHolderOptions = {}) {
        super(relay);
        // Its own: tests change it, and may have made it from what they share
        this.folder = { ...folder };
        const { features = FOLDER_FEATURES, honours = true, diskState = "writable" } = options;
        this.meta.set("protocol", 1);
        this.meta.set("features", features);
        if (features.includes("disk-receipts")) {
            this.meta.set("diskState", diskState);
        }
        if (honours && features.includes("file-list")) {
            this.meta.observe(({ keysChanged }) => {
                if (keysChanged.has("listFiles")) {
                    // Never inside the change that brought it
                    queueMicrotask(() => this.publish());
                }
            });
        }
        if (honours && features.includes("open-request")) {
            this.requests.observe(() => {
                this.mostWaiting = Math.max(this.mostWaiting, this.requests.size);
                if (!this.slow) {
                    queueMicrotask(() => this.answerAll());
                }
            });
        }
    }

    /** Brings the list up to date, if somebody has asked for it */
    publish() {
        if (this.meta.get("listFiles") !== true) {
            return;
        }
        const paths = Object.keys(this.folder).filter((path) => !skipped(path));
        const depth = (path: string) => path.split("/").length;
        const listed = paths.filter(plainPath).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1)).slice(0, this.options.mostListed ?? 10_000);
        const parts = new Map<string, unknown[]>();
        listed.forEach((path, i) => {
            const size = this.size(path);
            // Which part has a path is no part of the promise
            const key = String(i * 7 % PARTS);
            parts.set(key, [...parts.get(key) ?? [], [path, size, BINARY.test(path) ? "binary" : size > MAX_TEXT ? "large" : "text"]]);
        });
        this.doc.transact(() => {
            [...this.list.keys()].filter((key) => !parts.has(key)).forEach((key) => this.list.delete(key));
            parts.forEach((entries, key) => this.list.set(key, entries));
            this.meta.set("listInfo", { count: listed.length, cut: listed.length < paths.length });
        });
    }

    private size(path: string) {
        const content = this.folder[path]!;
        return typeof content === "number" ? content : Buffer.byteLength(content);
    }

    answerAll() {
        [...this.requests.keys()].slice(20).forEach((id) => this.settle(id, { ok: false, reason: "busy" }));
        for (const [id, request] of [...this.requests]) {
            this.settle(id, this.answer(request));
        }
    }

    private answer(request: unknown): Record<string, unknown> {
        const { op, path } = (request ?? {}) as { op?: unknown; path?: unknown };
        this.asked.push(path);
        if (op !== "open" || typeof path !== "string") {
            return { ok: false, reason: "bad-request" };
        }
        if (!plainPath(path)) {
            return { ok: false, reason: "bad-path" };
        }
        const refuse = (reason: string) => ({ ok: false, reason, path });
        if (skipped(path)) {
            return refuse("skipped");
        }
        if (!this.files.has(path)) {
            if (this.meta.get("diskState") === "lapsed") {
                return refuse("no-permission");
            }
            const content = Object.hasOwn(this.folder, path) ? this.folder[path] : undefined;
            if (content === undefined) {
                return refuse("not-found");
            }
            if (this.size(path) > MAX_TEXT) {
                return refuse("too-large");
            }
            if (typeof content === "number") {
                return refuse("not-text");
            }
            // In a change of its own, before the answer
            this.put(path, content);
        }
        return { ok: true, path };
    }

    /** Replaces a request by its answer. An id of the wrong form gets none */
    settle(id: string, answer: Record<string, unknown>) {
        this.doc.transact(() => {
            this.requests.delete(id);
            if (/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
                this.answers.set(id, answer);
            }
        });
    }

    /** Writes the text that the file has now to the disk, and says so */
    save(path: string) {
        const text = this.text(path)!;
        this.folder[path] = text;
        this.disk.set(path, { state: "written", hash: hashOf(text), at: Date.now() });
    }

    pending(path: string) {
        this.disk.set(path, { state: "pending" });
    }

    fail(path: string, code: string, message: string) {
        this.disk.set(path, { state: "failed", code, message });
    }
}
