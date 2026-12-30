import { afterEach, beforeEach, expect, test, vi } from "vitest";
import pollWatcher from "../app/js/fs/poll_watcher.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
    let tag: string | number = "1";
    const fs = {
        getCacheTag: vi.fn(() => (typeof tag === "number" ? Promise.reject(tag) : Promise.resolve(tag)))
    };
    const watcher = pollWatcher(fs, 1000);
    watcher.setCacheTag("/a", "1");
    return { watcher, setTag: (value: string | number) => (tag = value) };
}

test("unwatching a callback that is not registered removes nothing", async () => {
    const { watcher, setTag } = setup();
    const callback = vi.fn();
    watcher.watchFile("/a", callback);
    watcher.unwatchFile("/a", () => {});
    setTag("2");
    await vi.advanceTimersByTimeAsync(1000);
    expect(callback).toHaveBeenCalledWith("/a", "changed");
});

test("unwatching removes only that callback", async () => {
    const { watcher, setTag } = setup();
    const first = vi.fn();
    const second = vi.fn();
    watcher.watchFile("/a", first);
    watcher.watchFile("/a", second);
    watcher.unwatchFile("/a", first);
    setTag("2");
    await vi.advanceTimersByTimeAsync(1000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
});

test("a watcher may watch again from its 'deleted' notification", async () => {
    const { watcher, setTag } = setup();
    const seen: string[] = [];
    const callback = (path: string, kind: string) => {
        seen.push(kind);
        watcher.unwatchFile(path, callback);
        setTimeout(() => watcher.watchFile(path, callback));
    };
    watcher.watchFile("/a", callback);
    setTag(404);
    await vi.advanceTimersByTimeAsync(1001);
    setTag("3");
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual(["deleted", "changed"]);
});
