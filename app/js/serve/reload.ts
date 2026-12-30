/**
 * Live reload: after files of the served project have been saved, the site tabs
 * are told to load again. See docs/static-server.md, section 3.9.
 *
 * The switch lives here, in the memory of the editor's tab. The server tab only
 * shows it and asks for a change over its port; served pages, which share the
 * server tab's origin, have no way to that port.
 */
import type { FsPath } from "../../types/fs";
import { fileRefusal } from "./request_path.ts";

/** Saves closer together than this cause one reload. */
export const RELOAD_DELAY = 500;

export class ReloadOnSave {
    private enabled: boolean;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly send: () => void;

    constructor(send: () => void, on = true) {
        this.send = send;
        this.enabled = on;
    }

    get on(): boolean {
        return this.enabled;
    }

    set on(value: boolean) {
        this.enabled = value;
        if (!value) {
            this.cancel();
        }
    }

    /** The file at `path` was saved, created, deleted, or found changed on disk. */
    changed(path: FsPath): void {
        // A file that is not served changes nothing on the site, and a page must
        // not learn from a reload that such a file was saved
        if (!this.enabled || !path.startsWith("/") || fileRefusal(path) !== null) {
            return;
        }
        this.cancel();
        this.timer = setTimeout(this.send, RELOAD_DELAY);
    }

    cancel(): void {
        clearTimeout(this.timer);
    }
}
