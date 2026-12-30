/**
 * A controllable backend for tests: wraps the live `fs` (or `configfs`)
 * service object, so that reads and writes can be held, released in any order,
 * or made to fail. It exists only in the page under test; no application code
 * knows about it.
 */
import type { Page } from "@playwright/test";

export interface FsControl {
    /** Writes are kept back until released */
    holdWrites: boolean;
    held: { path: string; content: string; release(): void }[];
    /** Every write asked for, in order */
    writes: { path: string; content: string }[];
    /** Writes reject with this while set */
    failWrites: unknown;
    /** path -> value that reading it rejects with */
    failReads: Record<string, unknown>;
    /** The unwrapped methods, to act as "somebody else" */
    real: { readFile: Function; writeFile: Function; deleteFile: Function };
}

declare global {
    interface Window {
        fsControl: FsControl;
    }
}

export function installFsControl(page: Page) {
    return page.evaluate(() => {
        const fs = window.zed!.getService("fs");
        const real = {
            readFile: fs.readFile.bind(fs),
            writeFile: fs.writeFile.bind(fs),
            deleteFile: fs.deleteFile.bind(fs)
        };
        const control: FsControl = (window.fsControl = {
            holdWrites: false,
            held: [],
            writes: [],
            failWrites: undefined,
            failReads: {},
            real
        });
        fs.readFile = (path: string, binary?: boolean) =>
            path in control.failReads ? Promise.reject(control.failReads[path]) : real.readFile(path, binary);
        fs.writeFile = (path: string, content: string, binary?: boolean) => {
            // The editor's own state file is left alone
            if (path === "/.zedstate") {
                return real.writeFile(path, content, binary);
            }
            control.writes.push({ path, content });
            if (control.failWrites !== undefined) {
                return Promise.reject(control.failWrites);
            }
            if (!control.holdWrites) {
                return real.writeFile(path, content, binary);
            }
            return new Promise((resolve, reject) => {
                control.held.push({
                    path,
                    content,
                    release: () => {
                        real.writeFile(path, content, binary).then(resolve, reject);
                    }
                });
            });
        };
    });
}

/** Lets held writes through, in the order given by `order` */
export function releaseWrites(page: Page, order: "first-first" | "last-first" = "first-first") {
    return page.evaluate((order) => {
        const control = window.fsControl;
        control.holdWrites = false;
        const held = control.held.splice(0);
        if (order === "last-first") {
            held.reverse();
        }
        held.forEach((write) => write.release());
    }, order);
}

/** What is stored, bypassing the controls; null if there is no such file */
export function diskRead(page: Page, path: string): Promise<string | null> {
    return page.evaluate(
        (path) => window.fsControl.real.readFile(path).then((text: string) => text, () => null),
        path
    );
}

/**
 * A write by "somebody else": straight into browser storage, so that the
 * editor's backend does not know of it. Strings are stored as text; with
 * `binary` the characters are stored as bytes.
 */
export function diskWrite(page: Page, path: string, content: string, binary = false, namespace = "scratch") {
    return page.evaluate(
        ([path, content, binary, namespace]) =>
            new Promise<void>((resolve, reject) => {
                const request = indexedDB.open("zed-fs-" + namespace);
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const db = request.result;
                    const tx = db.transaction("files", "readwrite");
                    tx.objectStore("files").put({
                        path,
                        content: binary ? Uint8Array.from(content, (c) => c.charCodeAt(0)) : content,
                        tag: "elsewhere-" + Math.random()
                    });
                    tx.oncomplete = () => {
                        db.close();
                        resolve();
                    };
                    tx.onabort = () => reject(tx.error);
                };
            }),
        [path, content, binary, namespace] as const
    );
}
