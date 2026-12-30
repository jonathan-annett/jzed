/**
 * What the holder writes into the document besides the files: what it can do, the
 * list of the folder, the answers to requests, the receipts and the state of the
 * folder (the session protocol, sections 5.4, 5.6 to 5.9 and 10.1).
 *
 * Every device has the key of the document and can change these, too. So all of
 * them are kept here as well, and put back when somebody else has changed them.
 * That is a repair, not a wall: for a moment the others see what was forged.
 */
import * as Y from "yjs";
import type { Environment, Timer } from "./environment.ts";
import { MAX_FILE_BYTES } from "./document.ts";
import { MAX_LISTED, MAX_LISTED_CHARACTERS, MAX_REQUESTS, type DiskState, type OpenRefusal, type Receipt } from "./folder.ts";
import { looksBinary } from "./host_files.ts";
import { pathProblem } from "./untrusted.ts";

/** Exactly what is built. `mixed-line-breaks` is what `app/js/fs/session_live.ts` does for the editor of the holder; `forget-deletes-copy` is about aceedit's page */
export const HOST_FEATURES = ["split-sync", "save-over-1mb", "file-list", "open-request", "disk-receipts", "disk-watch", "cursors", "mixed-line-breaks"] as const;

const PARTS = 64;
const LIST_EVERY = 1_000;
const RELIST_EVERY = 30_000;
/** Sizes are asked for by so many at a time */
const SIZES_AT_ONCE = 50;
const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_ANSWERS = 100;
const ANSWER_LASTS = 2 * 60_000;
const RECEIPTS_AFTER = 50;
/** What others change here is put back at most this often, so that nobody can keep this side busy */
const MEND_EVERY = 1_000;

/** Origin of all changes made here */
export const HOLDER = Symbol("holder");

type HolderKey = "protocol" | "features" | "folder" | "device" | "active" | "lastRename" | "listInfo" | "diskState";
const HOLDER_KEYS: readonly HolderKey[] = ["protocol", "features", "folder", "device", "active", "lastRename", "listInfo", "diskState"];

export interface HostShareOptions {
    env: Environment;
    doc: Y.Doc;
    folder: string | null;
    device: string;
    open: (path: string) => Promise<OpenRefusal | null>;
    /** Names of files that may be known to others, or null if they cannot be told */
    list: (age: number) => Promise<ReadonlySet<string> | null>;
    size: (path: string) => Promise<number | null>;
    pullAll: () => void;
    /** Whether anybody is there to read a new list */
    isWatched: () => boolean;
}

type StoredReceipt = Receipt & { at?: number };

export class HostShare {
    private readonly meta: Y.Map<unknown>;
    private readonly requests: Y.Map<unknown>;
    /** What each of these has to be. A key that is not here must not be there */
    private readonly own: Record<"list" | "answers" | "disk", Map<string, unknown>> = { list: new Map(), answers: new Map(), disk: new Map() };
    private readonly about = new Map<HolderKey, unknown>();
    private readonly sizes = new Map<string, number>();
    private active = false;
    private answering = false;
    private listing = false;
    private listAgain = false;
    private mendedAt = -Infinity;
    private mending: Timer = null;
    private listTimer: Timer = null;
    private receiptTimer: Timer = null;
    private readonly answerTimers = new Set<Timer>();

    constructor(private readonly options: HostShareOptions) {
        const { doc, folder, device } = options;
        this.meta = doc.getMap("meta");
        this.requests = doc.getMap("requests");
        this.about.set("protocol", 1).set("features", [...HOST_FEATURES]).set("device", device).set("diskState", "writable" satisfies DiskState);
        if (folder !== null) {
            this.about.set("folder", folder);
        }
    }

    start() {
        this.active = true;
        const active = this.meta.get("active");
        if (!pathProblem(active)) {
            this.about.set("active", active);
        }
        this.mend();
        this.meta.observe(this.onMeta);
        for (const name of ["list", "answers", "disk"] as const) {
            this.options.doc.getMap(name).observe(this.onOwn);
        }
        this.requests.observe(this.onRequests);
        this.listSoon(0);
        void this.answerAll();
        if (this.meta.get("pullAll") === true) {
            this.options.pullAll();
        }
    }

    stop() {
        if (!this.active) {
            return;
        }
        if (this.receiptTimer !== null) {
            this.mend();
        }
        this.active = false;
        this.meta.unobserve(this.onMeta);
        for (const name of ["list", "answers", "disk"] as const) {
            this.options.doc.getMap(name).unobserve(this.onOwn);
        }
        this.requests.unobserve(this.onRequests);
        for (const timer of [this.mending, this.listTimer, this.receiptTimer, ...this.answerTimers]) {
            this.options.env.clearTimeout(timer);
        }
    }

    /** Whether a part of the document has no text of files in it */
    isNote(type: unknown): boolean {
        return type === this.requests || ["list", "answers", "disk"].some((name) => type === this.options.doc.getMap(name));
    }

    // ---- keeping it as it has to be -------------------------------------------------------

    private readonly onOwn = (_event: unknown, transaction: Y.Transaction) => {
        if (transaction.origin !== HOLDER) {
            this.mendSoon();
        }
    };

    private readonly onMeta = ({ keysChanged }: Y.YMapEvent<unknown>, transaction: Y.Transaction) => {
        if (transaction.origin === HOLDER) {
            return;
        }
        if (HOLDER_KEYS.some((key) => keysChanged.has(key))) {
            this.mendSoon();
        }
        if (keysChanged.has("listFiles")) {
            this.listSoon(0);
        }
        if (keysChanged.has("pullAll") && this.meta.get("pullAll") === true) {
            this.options.pullAll();
        }
    };

    private mendSoon() {
        const { env } = this.options;
        this.mending ??= env.setTimeout(() => {
            this.mending = null;
            this.mendedAt = env.now();
            this.mend();
        }, Math.max(0, this.mendedAt + MEND_EVERY - env.now()));
    }

    /** Makes the document say what is so, changing only what differs */
    private mend() {
        const { doc } = this.options;
        doc.transact(() => {
            for (const key of HOLDER_KEYS) {
                put(this.meta, key, this.about.get(key));
            }
            for (const name of ["list", "answers", "disk"] as const) {
                const shared = doc.getMap(name);
                for (const key of [...shared.keys()]) {
                    if (!this.own[name].has(key)) {
                        shared.delete(key);
                    }
                }
                this.own[name].forEach((value, key) => put(shared, key, value));
            }
        }, HOLDER);
    }

    private tell(key: HolderKey, value: unknown) {
        this.about.set(key, value);
        if (this.active) {
            this.options.doc.transact(() => put(this.meta, key, value), HOLDER);
        }
    }

    setDiskState(state: DiskState) {
        this.tell("diskState", state);
    }

    setActive(path: string | undefined) {
        this.tell("active", path);
    }

    // ---- receipts ---------------------------------------------------------------------------

    /** Several are shared together, a moment later */
    receipt(path: string, receipt: Receipt) {
        const old = this.own.disk.get(path) as StoredReceipt | undefined;
        if (old && same({ ...old, at: 0 }, { ...receipt, at: 0 })) {
            // Finding the same again is no news
            return;
        }
        this.own.disk.set(path, receipt.state === "written" ? { ...receipt, at: this.options.env.now() } : receipt);
        this.receiptsSoon();
    }

    dropReceipt(path: string) {
        if (this.own.disk.delete(path)) {
            this.receiptsSoon();
        }
    }

    private receiptsSoon() {
        if (this.active) {
            this.receiptTimer ??= this.options.env.setTimeout(() => {
                this.receiptTimer = null;
                this.mend();
            }, RECEIPTS_AFTER);
        }
    }

    // ---- the list -----------------------------------------------------------------------------

    /** Only after a device has asked for it */
    get listWanted(): boolean {
        return this.meta.get("listFiles") === true;
    }

    listSoon(after = LIST_EVERY, age = LIST_EVERY) {
        if (!this.active || !this.listWanted) {
            return;
        }
        if (this.listing) {
            this.listAgain = true;
            return;
        }
        this.listTimer ??= this.options.env.setTimeout(() => {
            this.listTimer = null;
            this.listing = true;
            void this.publish(age).catch(() => {}).then(() => {
                this.listing = false;
                // Files made by other programs are found while somebody looks
                this.listSoon(this.listAgain ? LIST_EVERY : RELIST_EVERY, this.listAgain ? LIST_EVERY : 0);
                this.listAgain = false;
            });
        }, after);
    }

    /** A list that waits for its turn is made sooner */
    listChanged() {
        if (this.listTimer !== null) {
            this.options.env.clearTimeout(this.listTimer);
            this.listTimer = null;
        }
        this.listSoon();
    }

    private async publish(age: number) {
        if (!this.options.isWatched() && this.about.has("listInfo")) {
            return;
        }
        const all = await this.options.list(age);
        if (!all) {
            return;
        }
        const depth = (path: string) => path.split("/").length;
        const paths = [...all].map((path) => [depth(path), path] as const).sort(([a, p], [b, q]) => a - b || (p < q ? -1 : 1)).map(([, path]) => path);
        let characters = 0;
        const listed = paths.slice(0, MAX_LISTED).filter((path) => (characters += path.length) <= MAX_LISTED_CHARACTERS);
        for (const path of this.sizes.keys()) {
            if (!all.has(path)) {
                this.sizes.delete(path);
            }
        }
        const unknown = listed.filter((path) => !this.sizes.has(path));
        for (let i = 0; i < unknown.length && this.active; i += SIZES_AT_ONCE) {
            await Promise.all(unknown.slice(i, i + SIZES_AT_ONCE).map(async (path) => {
                const size = await this.options.size(path);
                if (size !== null) {
                    this.sizes.set(path, size);
                }
            }));
        }
        if (!this.active) {
            return;
        }
        const parts = new Map<string, unknown[]>();
        for (const path of listed) {
            const size = this.sizes.get(path) ?? 0;
            const part = partOf(path);
            const entries = parts.get(part) ?? [];
            parts.set(part, entries);
            entries.push([path, size, looksBinary(path) ? "binary" : size > MAX_FILE_BYTES ? "large" : "text"]);
        }
        this.own.list = parts;
        this.about.set("listInfo", { count: listed.length, cut: listed.length < all.size });
        this.mend();
    }

    /** After a file was read or written */
    setSize(path: string, bytes: number) {
        if (this.sizes.has(path)) {
            this.sizes.set(path, bytes);
        }
    }

    // ---- requests ------------------------------------------------------------------------------

    private readonly onRequests = () => void this.answerAll();

    /** One after the other, so that a flood of them costs little */
    private async answerAll() {
        if (this.answering) {
            return;
        }
        this.answering = true;
        try {
            // Not inside the change that brought them
            await null;
            while (this.active && this.requests.size) {
                this.refuseExcess();
                const [id] = this.requests.keys();
                if (id === undefined) {
                    return;
                }
                const answer = REQUEST_ID.test(id) ? await this.answer(this.requests.get(id)) : null;
                if (this.active) {
                    this.settle([[id, answer]]);
                }
            }
        } finally {
            this.answering = false;
        }
    }

    private refuseExcess() {
        const excess = [...this.requests.keys()].slice(MAX_REQUESTS);
        if (excess.length) {
            this.settle(excess.map((id, i) => [id, i < MAX_ANSWERS && REQUEST_ID.test(id) ? { ok: false, reason: "busy" } : null]));
        }
    }

    private async answer(request: unknown): Promise<object> {
        const { op, path } = (typeof request === "object" && request !== null ? request : {}) as { op?: unknown; path?: unknown };
        if (op !== "open" || typeof path !== "string") {
            return { ok: false, reason: "bad-request" };
        }
        if (pathProblem(path)) {
            return { ok: false, reason: "bad-path" };
        }
        const reason = await this.options.open(path);
        return reason ? { ok: false, reason, path } : { ok: true, path };
    }

    /** Replaces requests by their answers. One that was withdrawn gets none */
    private settle(answers: [string, object | null][]) {
        const { doc, env } = this.options;
        doc.transact(() => {
            for (const [id, answer] of answers) {
                if (!this.requests.has(id)) {
                    continue;
                }
                this.requests.delete(id);
                if (!answer) {
                    continue;
                }
                this.own.answers.set(id, answer);
                const timer = env.setTimeout(() => {
                    this.answerTimers.delete(timer);
                    if (this.own.answers.delete(id)) {
                        this.mend();
                    }
                }, ANSWER_LASTS);
                this.answerTimers.add(timer);
            }
            for (const id of [...this.own.answers.keys()].slice(0, Math.max(0, this.own.answers.size - MAX_ANSWERS))) {
                this.own.answers.delete(id);
            }
            this.mend();
        }, HOLDER);
    }
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function put(map: Y.Map<unknown>, key: string, value: unknown) {
    if (value === undefined) {
        if (map.has(key)) {
            map.delete(key);
        }
        return;
    }
    const old = map.get(key);
    // A shared type in its place is never the same
    if (old instanceof Y.AbstractType || !same(old, value)) {
        map.set(key, value);
    }
}

function partOf(path: string): string {
    let number = 0;
    for (let i = 0; i < path.length; i++) {
        number = (number * 31 + path.charCodeAt(i)) >>> 0;
    }
    return String(number % PARTS);
}
