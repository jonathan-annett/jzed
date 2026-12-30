/** Live reload: which saves cause one, and how many. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RELOAD_DELAY, ReloadOnSave } from "../app/js/serve/reload.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function counted(on?: boolean) {
    const send = vi.fn();
    return { send, reload: new ReloadOnSave(send, on) };
}

describe("reload on save", () => {
    it("is on, and saves in quick succession cause one reload", () => {
        const { send, reload } = counted();
        expect(reload.on).toBe(true);
        for (const path of ["/a.html", "/b.css", "/a.html"]) {
            reload.changed(path);
            vi.advanceTimersByTime(RELOAD_DELAY - 1);
        }
        expect(send).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(send).toHaveBeenCalledTimes(1);
        reload.changed("/a.html");
        vi.advanceTimersByTime(RELOAD_DELAY);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it("does nothing when switched off, not even for a save just before", () => {
        const { send, reload } = counted();
        reload.changed("/a.html");
        reload.on = false;
        reload.changed("/a.html");
        vi.runAllTimers();
        // Switching on does not make up for what was missed
        reload.on = true;
        vi.runAllTimers();
        expect(send).not.toHaveBeenCalled();
        reload.changed("/a.html");
        vi.runAllTimers();
        expect(send).toHaveBeenCalledTimes(1);
        expect(counted(false).reload.on).toBe(false);
    });

    it("ignores files that are not served, and documents that are not files", () => {
        const { send, reload } = counted();
        for (const path of ["/.env", "/.git/config", "/a/.zedstate", "/zedconfig.json", "/ZEDSTA~1", "zed::search", "", "/__jzed__/x"]) {
            reload.changed(path);
        }
        vi.runAllTimers();
        expect(send).not.toHaveBeenCalled();
        reload.changed("/.well-known/x");
        vi.runAllTimers();
        expect(send).toHaveBeenCalledTimes(1);
    });
});
