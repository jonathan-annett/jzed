/** What the user is told while sharing a folder */
import { describe, expect, it } from "vitest";
import { hasOwnExtensions, isShareable, shareRefusal } from "../app/js/fs/session_host_rules.ts";
import { codeProblem, describeHosting, hostingEnd, invitationEnd, noticeText, startProblem, unsavedReason, type HostKnown } from "../app/js/fs/session_host_status.ts";

const known = (change: Partial<HostKnown> = {}): HostKnown =>
    ({ state: "synced", others: 1, disk: "writable", unsaved: 0, pending: false, tooLarge: false, ...change });
const label = (change: Partial<HostKnown>) => describeHosting(known(change)).label;

describe("the sign in the bar", () => {
    it("says how many are here, and what is wrong", () => {
        expect(label({})).toBe("Sharing · 1 device");
        expect(label({ others: 2 })).toBe("Sharing · 2 devices");
        expect(label({ others: 0, state: "syncing" })).toBe("Sharing · nobody else here");
        expect(label({ state: "offline" })).toBe("Sharing · not connected");
        expect(label({ state: "connecting", others: 0 })).toBe("Sharing · not connected");
        expect(label({ pending: true })).toBe("Sharing · 1 device · not on disk yet");
        expect(label({ unsaved: 1 })).toBe("Sharing · 1 device · 1 file not on disk");
        expect(label({ unsaved: 3, state: "offline" })).toBe("Sharing · not connected · 3 files not on disk");
        expect(label({ disk: "lapsed", unsaved: 3 })).toBe("Sharing · folder cannot be written");
        expect(label({ tooLarge: true })).toBe("Sharing stopped working · too much was sent");
    });

    it("begins with Sharing in every state, and says that all is on the disk only when it is", () => {
        for (const state of ["connecting", "syncing", "synced", "offline"] as const) {
            for (let bits = 0; bits < 32; bits++) {
                const has = (bit: number) => !!(bits & bit);
                const status = describeHosting(known({
                    state, others: has(1) ? 2 : 0, disk: has(2) ? "writable" : "lapsed", unsaved: has(4) ? 1 : 0, pending: has(8), tooLarge: has(16)
                }));
                expect(status.label).toMatch(/^Sharing/);
                const good = has(2) && !has(4) && !has(8) && !has(16);
                expect(status.detail.includes("All shared files are on the disk"), JSON.stringify([state, bits])).toBe(good);
                expect(status.tone === "bad").toBe(!has(2) || has(4) || has(16));
                expect(status.label + status.detail).not.toMatch(/\bsaved\b/i);
            }
        }
    });
});

it("each way in which an invitation ends has its own words, and only one is good", () => {
    const error = {} as never;
    const all = [
        invitationEnd({ outcome: "approved", device: "x", confirmed: true }), invitationEnd({ outcome: "approved", device: "x", confirmed: false }),
        invitationEnd({ outcome: "second-device" }), invitationEnd({ outcome: "too-many-attempts" }), invitationEnd({ outcome: "timed-out" }),
        invitationEnd({ outcome: "cancelled" }), invitationEnd({ outcome: "unreachable", wasConnected: true }), invitationEnd({ outcome: "unreachable", wasConnected: false }),
        invitationEnd({ outcome: "revoked" }), invitationEnd({ outcome: "failed", error })
    ];
    expect(new Set(all.map(({ message }) => message)).size).toBe(all.length);
    expect(all.map(({ good }) => good)).toEqual([true, true, ...Array(8).fill(false)]);
    expect(all.slice(2).every(({ message }) => /Nobody was let in|nobody was let in|nobody can be invited/.test(message))).toBe(true);
    expect([codeProblem("wrong", 1), codeProblem("wrong", 4)]).toEqual(["That is not the code of the other device. 1 attempt left.", "That is not the code of the other device. 4 attempts left."]);
    expect(new Set((["malformed", "nobody", "ignored"] as const).map((answer) => codeProblem(answer, 5))).size).toBe(3);
});

it("each notice, reason and end has its own words", () => {
    expect(noticeText({ kind: "conflict", path: "a", copy: "a.bak" })).toContain("from the disk is in a.bak");
    expect(noticeText({ kind: "name-taken", path: "a", copy: "a (guest)" })).toContain("Your file was not touched");
    expect(noticeText({ kind: "refused", path: ".env", reason: "This name is closed" })).toBe("A guest tried to add .env. It was taken out and not written. This name is closed.");
    expect(noticeText({ kind: "limit", reason: "Too much" })).toBe("A limit was reached. Too much.");
    const codes = ["no-permission", "missing", "too-large", "not-text"] as const;
    expect(new Set(codes.map((code) => unsavedReason({ code, message: "theirs" }))).size).toBe(4);
    expect(unsavedReason({ code: "error", message: "A file with this name cannot be made." })).toBe("A file with this name cannot be made.");
    // What the user did needs no message
    expect([hostingEnd("stopped"), hostingEnd("revoked")]).toEqual([null, null]);
    expect(new Set((["revoked-elsewhere", "lock-lost", "not-allowed", "forgotten"] as const).map(hostingEnd)).size).toBe(4);
    const problems = ["held-elsewhere", "has-extensions", "unknown-relay", "not-saved", "unwritten", "unreachable", "permission", "storage", "other"];
    expect(new Set(problems.map((code) => startProblem({ code }))).size).toBe(problems.length);
    expect(startProblem(null)).toBe(startProblem(new Error("SECRET")));
});

it("only folders on this device can be shared, and the others say why not", () => {
    expect(isShareable("local:1a-2b")).toBe(true);
    expect(shareRefusal("local:1a-2b")).toBeNull();
    const others = ["scratch:", "aceedit:1", "config:", "manual:", "gh:a/b", "zip:0b0e1c5a-0000-4000-8000-000000000001"];
    expect(others.map(isShareable)).toEqual(Array(6).fill(false));
    expect(new Set(others.map(shareRefusal)).size).toBe(6);
    expect(shareRefusal("scratch:")).toContain("The scratch project cannot be shared");
});

it("what counts as an extension of the project's own", () => {
    for (const none of [undefined, null, 5, "x", [], {}, { commands: {} }, { packages: [] }, { modes: { php: { extensions: ["x"], commands: {} } } }, { modes: [] }, { preferences: { a: 1 }, keys: { a: "b" } }]) {
        expect(hasOwnExtensions(none), JSON.stringify(none)).toBe(false);
    }
    for (const some of [{ commands: { a: {} } }, { commands: "x" }, { packages: ["!a"] }, { imports: ["x"] }, { handlers: { a: 1 } }, { modes: { php: { handlers: { a: [] } } } }]) {
        expect(hasOwnExtensions(some), JSON.stringify(some)).toBe(true);
    }
});
