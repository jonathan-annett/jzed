/** Forgetting a shared session is one operation: the order of its steps, and what a failure leaves */
import { beforeEach, expect, it, vi } from "vitest";

const steps: string[] = [];
/** The step that fails */
let broken = "";
const step = async (name: string) => {
    if (broken === name) {
        throw new Error("broken");
    }
    steps.push(name);
};
let answer = true;
const askToForget = vi.fn(async () => answer);
vi.mock("../app/js/fs/session_forget_dialog.ts", () => ({ askToForget }));
vi.mock("../app/js/fs/session_store.ts", () => ({
    getProject: async () => ({ id: "p", session: "s" }),
    removeProject: () => step("mapping, state, recovery"),
    removeProjectDatabase: () => step("database"),
    projectFor: vi.fn(), sessionRecovery: vi.fn(), sessionState: {}
}));
vi.mock("../app/js/session/index.ts", () => ({
    IndexedDbStorage: class {},
    SessionClient: class {
        sessions = async () => [{ id: "s", name: "folder", device: "Mac" }];
        forget = () => step("key and copy");
    }
}));
const notices = { showNotice: vi.fn(), clearNotice: vi.fn(), describeError: (error: Error) => error.message };
vi.mock("../app/js/lib/notices.js", () => notices);
vi.mock("../app/js/fs/local_gate.ts", () => ({ showGate: vi.fn() }));
Object.assign(globalThis, { location: { origin: "http://localhost" } });

const { forgetByUser } = await import("../app/js/fs/session_project.ts");
const entry = () => step("entry");
const ALL = ["key and copy", "mapping, state, recovery", "database", "entry"];

beforeEach(() => {
    steps.length = 0;
    broken = "";
    answer = true;
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
});

it("asks once, with the names, and does nothing without a yes", async () => {
    answer = false;
    expect(await forgetByUser("p", "title", entry)).toBe(false);
    expect(askToForget.mock.calls).toEqual([[{ name: "title", folder: "folder", device: "Mac" }]]);
    expect(steps).toEqual([]);
});

it("deletes the key first and the entry last", async () => {
    expect(await forgetByUser("p", "title", entry)).toBe(true);
    expect(steps).toEqual(ALL);
    expect(askToForget).toHaveBeenCalledOnce();
    expect(notices.showNotice).not.toHaveBeenCalled();
});

it.each(ALL)("when '%s' fails, stops there, says so, and can be tried again", async (failing) => {
    broken = failing;
    expect(await forgetByUser("p", "title", entry)).toBe(false);
    expect(steps).toEqual(ALL.slice(0, ALL.indexOf(failing)));
    expect(notices.showNotice).toHaveBeenCalledWith("session:forget", expect.stringContaining("(broken)"));
    broken = "";
    steps.length = 0;
    expect(await forgetByUser("p", "title", entry)).toBe(true);
    expect(steps).toEqual(ALL);
});
