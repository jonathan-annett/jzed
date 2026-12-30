/** What the user is told about a shared session, and about a link or a pairing that did not work */
import { expect, it, vi } from "vitest";
import type { Session, SessionEvents } from "../app/js/session/index.ts";
import { describeStatus, SessionWatch, type Known } from "../app/js/fs/session_status.ts";
import { joinFailure, linkProblem } from "../app/js/fs/session_join_dialog.ts";

const known = (change: Partial<Known> = {}): Known =>
    ({ state: "synced", holder: true, others: true, unsent: false, tooLarge: false, ended: null, ...change });
const label = (change: Partial<Known>) => describeStatus(known(change)).label;

it("has a label for every state, and 'shared' only if somebody gets the changes", () => {
    expect(label({})).toBe("Shared");
    expect(label({ holder: false })).toBe("Shared · other computer away");
    expect(label({ holder: false, others: false })).toBe("Other computer away");
    expect(label({ holder: false, others: false, unsent: true })).toBe("Not sent · other computer away");
    expect(label({ state: "syncing", holder: false, others: false })).toBe("Other computer away");
    expect(label({ state: "syncing" })).toBe("Waiting for an answer");
    expect(label({ state: "syncing", unsent: true })).toBe("Not sent · waiting for an answer");
    for (const state of ["offline", "connecting"] as const) {
        expect(label({ state, holder: false, others: false })).toBe("Not connected");
        expect(label({ state, holder: false, others: false, unsent: true })).toBe("Not sent · not connected");
    }
    expect(label({ tooLarge: true })).toBe("Session too large");
    for (const [ended, text] of [["left", "Session closed"], ["forgotten", "Session forgotten"], ["revoked", "Session ended by the other side"]] as const) {
        expect(label({ state: "ended", ended })).toBe(text);
        expect(label({ ended })).toBe(text);
    }
    expect(label({ state: "ended" })).toBe("Session closed");
});

it("never says that something was saved or is on a disk, and says what becomes of changes while the holder is away", () => {
    for (const state of ["connecting", "syncing", "synced", "offline", "ended"] as const) {
        for (let bits = 0; bits < 16; bits++) {
            const [holder, others, unsent, tooLarge] = [1, 2, 4, 8].map((bit) => !!(bits & bit)) as [boolean, boolean, boolean, boolean];
            const { label, detail } = describeStatus(known({ state, holder, others, unsent, tooLarge }));
            expect(label + detail).not.toMatch(/\bsaved\b|\bdisk\b/i);
            if (label.includes("away")) {
                expect(detail).toMatch(/kept.*will reach the files when it returns/);
            }
            expect(label.startsWith("Shared")).toBe(state === "synced" && (holder || others) && !tooLarge);
        }
    }
    expect(describeStatus(known({ ended: "revoked" })).detail).toContain("was deleted, including changes that had not been sent");
});

/** A session whose events the test sends */
function watched() {
    const listeners = new Map<string, ((event: any) => void)[]>();
    const session = {
        state: "synced", holderPresent: true, participants: [{}],
        on: (name: string, listener: (event: any) => void) => {
            listeners.set(name, [...listeners.get(name) ?? [], listener]);
            return () => {};
        }
    };
    const env = { time: 0, network: true, now: () => env.time, online: () => env.network };
    const changed = vi.fn();
    const watch = new SessionWatch(session as unknown as Session, changed, env);
    const emit = <Name extends keyof SessionEvents>(name: Name, event: unknown) => listeners.get(name)!.forEach((listener) => listener(event));
    const go = (change: Partial<typeof session>) => {
        Object.assign(session, change);
        emit("state", session.state);
    };
    const edit = (local = true) => emit("files", { local });
    return { env, watch, changed, emit, go, edit, label: () => watch.status.label };
}
const ALONE = { holderPresent: false, participants: [] };

it("changes made while nobody gets them are not sent, until somebody does", () => {
    const { env, go, edit, label, changed } = watched();
    expect(label()).toBe("Shared");
    go({ state: "offline", ...ALONE });
    expect(label()).toBe("Not connected");
    // Others' changes, found later in the offline copy, are none of ours
    edit(false);
    expect(label()).toBe("Not connected");
    changed.mockClear();
    edit();
    expect(changed).toHaveBeenCalled();
    expect(label()).toBe("Not sent · not connected");
    go({ state: "syncing" });
    expect(label()).toBe("Not sent · other computer away");
    go({ state: "synced", holderPresent: true, participants: [] });
    expect(label()).toBe("Shared");
    // Synced once, but alone now, and long after the last change
    env.time = 60_000;
    go(ALONE);
    expect(label()).toBe("Other computer away");
    edit();
    expect(label()).toBe("Not sent · other computer away");
    go({ holderPresent: true });
    expect(label()).toBe("Shared");
});

it("what was changed shortly before the connection was lost counts as not sent", () => {
    const { env, go, edit, label } = watched();
    edit();
    expect(label()).toBe("Shared");
    env.time = 59_999;
    go({ state: "offline", ...ALONE });
    expect(label()).toBe("Not sent · not connected");
    go({ state: "synced", holderPresent: true });
    env.time = 60_000;
    go({ state: "offline", ...ALONE });
    expect(label()).toBe("Not connected");
});

it("believes the browser when it says that there is no network", () => {
    const { env, edit, label, watch } = watched();
    env.network = false;
    watch.look();
    expect(label()).toBe("Not connected");
    edit();
    expect(label()).toBe("Not sent · not connected");
    env.network = true;
    watch.look();
    expect(label()).toBe("Shared");
});

it("follows the presence of the holder, errors and the end", () => {
    const { emit, go, label, changed } = watched();
    go({ holderPresent: false });
    expect(label()).toBe("Shared · other computer away");
    changed.mockClear();
    emit("participants", []);
    expect(changed).toHaveBeenCalledOnce();
    emit("error", { code: "file-too-large" });
    expect(label()).toBe("Shared · other computer away");
    emit("error", { code: "session-too-large" });
    expect(label()).toBe("Session too large");
    go({ state: "ended" });
    emit("ended", "revoked");
    expect(label()).toBe("Session ended by the other side");
});

it("says why joining failed, with a different message each, and the other side's text short and on one line", () => {
    const error = (code: string) => ({ outcome: "failed", error: { code } }) as never;
    const all = [
        { outcome: "rejected", reason: "" }, { outcome: "second-device" }, { outcome: "revoked" }, { outcome: "timed-out" }, { outcome: "cancelled" },
        { outcome: "unreachable", wasConnected: true }, { outcome: "unreachable", wasConnected: false }, { outcome: "private-note" },
        error("storage"), error("bad-record")
    ].map((result) => joinFailure(result as never));
    expect(new Set(all.map(({ message }) => message)).size).toBe(10);
    expect(all.filter((said) => "reason" in said)).toEqual([]);
    expect(all[3]!.message).toMatch(/^Nobody typed the code on the other computer in time/);
    const { reason } = joinFailure({ outcome: "rejected", reason: "no\n\u202e" + "x".repeat(300) });
    expect(reason).toMatch(/^no x+\.\.\.$/);
    expect(reason!.length).toBeLessThan(90);
});

it("says what is wrong with a link without the link, whatever the error holds", () => {
    const texts = ["bad-link", "unknown-relay", "other"].map((code) => linkProblem(Object.assign(new Error("SECRET"), { code })));
    expect(new Set(texts).size).toBe(3);
    expect(linkProblem(null)).toBe(texts[2]);
    expect(texts.join()).not.toContain("SECRET");
});
