/**
 * What is known of the disk of the computer that shares the folder, for the file
 * that is shown. A file is on that disk only if a receipt says "written" AND names
 * the text that the file has here now (the session protocol, section 5.8). So the text is
 * hashed when it has been left alone for a moment, and any change makes the hash
 * worthless at once.
 */
import type { DiskState, Receipt, Session } from "../session/index.ts";

/** Undefined where the holder has not said that it reports about its disk */
export interface OnDisk {
    folder: DiskState | null;
    /** `unknown`: no receipt for this very text. Null: no shared file is shown */
    file: "written" | "unknown" | Exclude<Receipt, { state: "written" }> | null;
    /** Other shared files that could not be written, with a slash in front */
    failed: string[];
}

export class DiskWatch {
    private path = "";
    /** Of the text of `path` now, or null if it is not known yet */
    private hash: string | null = null;
    /** Counts the changes, so that a hash that was asked for before one is not used after it */
    private version = 0;
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly session: Pick<Session, "on" | "folder"> & { files: Pick<Session["files"], "features" | "has"> },
        private readonly changed: () => void,
        /** A text is hashed when it has not been changed for so long */
        private readonly wait = 300
    ) {
        session.on("files", ({ added, removed, replaced, changed: edited }) => {
            if ([added, removed, replaced, edited].some((paths) => paths.includes(this.path))) {
                this.renew(wait);
            }
        });
        for (const name of ["disk", "features"] as const) {
            session.on(name, () => {
                if (this.hash === null && this.timer === undefined) {
                    this.renew(0);
                }
                changed();
            });
        }
        session.on("ended", () => {
            this.version++;
            clearTimeout(this.timer);
        });
    }

    /** The file that the user looks at, as the editor names it */
    show(path: string) {
        const shared = path.startsWith("/") ? path.slice(1) : "";
        if (shared !== this.path) {
            this.path = shared;
            this.renew(0);
        }
    }

    private renew(wait: number) {
        this.version++;
        this.hash = null;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.look();
        }, wait);
        this.changed();
    }

    private async look() {
        const { folder } = this.session;
        // Only where there is something to compare it with
        if (folder.receipt(this.path)?.state !== "written") {
            return;
        }
        const { version } = this;
        const hash = await folder.hash(this.path);
        if (version === this.version) {
            this.hash = hash;
            this.changed();
        }
    }

    get known(): OnDisk | undefined {
        const { files, folder } = this.session;
        if (!files.features.has("disk-receipts")) {
            return undefined;
        }
        const receipt = folder.receipt(this.path);
        return {
            folder: folder.diskState(),
            file: !files.has(this.path) ? null : !receipt ? "unknown" :
                receipt.state !== "written" ? receipt : receipt.hash === this.hash ? "written" : "unknown",
            failed: folder.failures().filter((path) => path !== this.path).map((path) => "/" + path)
        };
    }
}
