/** A failing upper layer must not be mistaken for a missing file */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import union from "../app/js/fs/union.js";
import { instantiate } from "./plugin";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function layer(result: { value?: unknown; error?: unknown }) {
    const method = vi.fn(() => ("error" in result ? Promise.reject(result.error) : Promise.resolve(result.value)));
    return { readFile: method, writeFile: method, deleteFile: method, getCacheTag: method, listFiles: method };
}

async function unionOf(...fileSystems: ReturnType<typeof layer>[]) {
    return instantiate(union, "fs", { fileSystems });
}

test("a missing file is read from the layer below", async () => {
    const fs = await unionOf(layer({ error: 404 }), layer({ value: "shipped" }));
    await expect(fs.readFile("/user.json")).resolves.toBe("shipped");
});

test("a read error is reported, not replaced by the layer below", async () => {
    const lower = layer({ value: "shipped" });
    const fs = await unionOf(layer({ error: "IndexedDB broke" }), lower);
    await expect(fs.readFile("/user.json")).rejects.toBe("IndexedDB broke");
    await expect(fs.getCacheTag("/user.json")).rejects.toBe("IndexedDB broke");
    expect(lower.readFile).not.toHaveBeenCalled();
});

test("a failed write is reported with its own error", async () => {
    const fs = await unionOf(layer({ error: "quota" }), layer({ error: 405 }));
    await expect(fs.writeFile("/a", "x")).rejects.toBe("quota");
    await expect(fs.deleteFile("/a")).rejects.toBe("quota");
});

test("a read-only layer is skipped when writing", async () => {
    const fs = await unionOf(layer({ error: 405 }), layer({ value: undefined }));
    await expect(fs.writeFile("/a", "x")).resolves.toBeUndefined();
});
