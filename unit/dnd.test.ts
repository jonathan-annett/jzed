/** Uploading a directory by dropping it on the window */
import { expect, test, vi } from "vitest";

const listeners: Record<string, (event: any) => void> = {};
vi.stubGlobal("document", {
    querySelector: () => ({ addEventListener: (name: string, fn: (event: any) => void) => (listeners[name] = fn) })
});
vi.stubGlobal(
    "FileReader",
    class {
        onload!: (event: any) => void;
        onerror?: () => void;
        readAsBinaryString(file: string) {
            queueMicrotask(() => this.onload({ target: { result: file } }));
        }
    }
);

const { default: dnd } = await import("../app/js/dnd.js");
const { instantiate } = await import("./plugin");

const file = (fullPath: string) => ({
    isFile: true,
    fullPath,
    file: (done: (content: string) => void) => done("content of " + fullPath)
});

// Like the browser, hands out at most 100 entries per call
const directory = (entries: object[]) => ({
    isDirectory: true,
    createReader: () => {
        let from = 0;
        return { readEntries: (done: (some: object[]) => void) => done(entries.slice(from, (from += 100))) };
    }
});

async function drop(
    entry: object,
    writeFile: (path: string) => Promise<void>,
    readFile: (path: string) => Promise<string> = () => Promise.reject(404),
    replace = false
) {
    const ui = {
        prompt: vi.fn(async (options: { input?: string; message: string }) =>
            options.message.startsWith("Already there") ? replace : options.input
        ),
        blockUI: vi.fn(),
        unblockUI: vi.fn()
    };
    const goto = { fetchFileList: vi.fn() };
    const api = await instantiate(dnd, "dnd", {}, { ui, fs: { writeFile, readFile }, goto, eventbus: { emit: () => undefined } });
    api.init();
    listeners.drop!({
        dataTransfer: { types: ["Files"], items: [{ webkitGetAsEntry: () => entry }] },
        stopPropagation() {},
        preventDefault() {}
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    return ui;
}

test("every file of a large directory tree is written, and the upload finishes", async () => {
    const written: string[] = [];
    const files = Array.from({ length: 150 }, (_, i) => file("/d/f" + i));
    const ui = await drop(directory([...files, directory([file("/d/sub/x")])]), async (path) => void written.push(path));
    expect(written).toHaveLength(151);
    expect(ui.unblockUI).toHaveBeenCalled();
    expect(ui.blockUI).toHaveBeenCalledTimes(1);
});

test("a failed upload is reported", async () => {
    const ui = await drop(directory([file("/d/a")]), () => Promise.reject("quota"));
    expect(ui.unblockUI).toHaveBeenCalled();
    expect(ui.prompt).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining("quota") }));
});

const existing = (path: string) => (path === "/d/a" ? Promise.resolve("old") : Promise.reject(404));

test("existing files are only replaced when the user says so", async () => {
    for (const [replace, expected] of [
        [false, ["/d/b"]],
        [true, ["/d/a", "/d/b"]]
    ] as const) {
        const written: string[] = [];
        const entry = directory([file("/d/a"), file("/d/b")]);
        const ui = await drop(entry, async (path) => void written.push(path), existing, replace);
        expect(written.sort()).toEqual(expected);
        expect(ui.prompt).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("/d/a") }));
    }
});

test("nothing is written when it cannot be told whether a file exists", async () => {
    const written: string[] = [];
    const ui = await drop(file("/a"), async (path) => void written.push(path), () => Promise.reject("locked"));
    expect(written).toEqual([]);
    expect(ui.prompt).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining("locked") }));
});
