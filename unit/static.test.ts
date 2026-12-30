import { expect, test, vi } from "vitest";

const fetchUrl = vi.fn();
vi.mock("../app/js/lib/http_cache.js", () => ({ default: { fetchUrl } }));

const { default: staticFs } = await import("../app/js/fs/static.js");
const { instantiate } = await import("./plugin");

test("only a 404 means the file does not exist", async () => {
    const fs = await instantiate(staticFs, "fs", { url: "config" });
    fetchUrl.mockReturnValue(Promise.reject(0));
    await expect(fs.getCacheTag("/a")).rejects.toBe(0);
    fetchUrl.mockReturnValue(Promise.reject(404));
    await expect(fs.getCacheTag("/a")).rejects.toBe(404);
});
