import { afterAll, expect, test, vi } from "vitest";

// The HTTP backend talks through jQuery
let answer: (request: any) => void;
vi.stubGlobal("$", {
    ajax(url: string | object, options: any) {
        const request = typeof url === "string" ? { ...options, url } : url;
        queueMicrotask(() => answer(request));
    }
});
vi.useFakeTimers();
afterAll(() => vi.unstubAllGlobals());

const { default: webFs } = await import("../app/js/fs/web.js");
const { instantiate } = await import("./plugin");

const xhr = (status: number) => ({ status, getResponseHeader: () => null });

async function create() {
    answer = (request) => request.success(request.type === "HEAD" ? "" : {}, "success", xhr(200));
    return instantiate(webFs, "fs", { url: "http://files" }, { history: { pushProject() {} } });
}

test("delete resolves when the server deletes and rejects when it does not", async () => {
    const fs = await create();
    answer = (request) => request.success("", "success", xhr(200));
    await expect(fs.deleteFile("/a")).resolves.toBeUndefined();
    answer = (request) => request.error(xhr(500));
    await expect(fs.deleteFile("/a")).rejects.toBe(500);
});

test("content that is not UTF-8 is an error", async () => {
    const fs = await create();
    const bytes = (...values: number[]) => (request: any) =>
        request.success(
            request.dataType === "arraybuffer" ? new Uint8Array(values).buffer : new TextDecoder().decode(new Uint8Array(values)),
            "success",
            xhr(200)
        );
    answer = bytes(0x68, 0xc3, 0xa9);
    await expect(fs.readFile("/a")).resolves.toBe("hé");
    answer = bytes(0xff, 0x81);
    await expect(fs.readFile("/a")).rejects.toBeInstanceOf(TypeError);
});
