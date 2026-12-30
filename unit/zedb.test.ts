import { expect, test, vi } from "vitest";

vi.stubGlobal("IDBKeyRange", {
    bound: (lower: unknown, upper: unknown, lowerOpen: boolean, upperOpen: boolean) => ({ lowerOpen: !!lowerOpen, upperOpen: !!upperOpen })
});

const zedb: any = (await import("../app/dep/zedb.js")).default;

test("'>' excludes the lower bound of a two-sided range", () => {
    expect(zedb.range(">", "a", "<=", "b")).toEqual({ lowerOpen: true, upperOpen: false });
    expect(zedb.range(">=", "a", "<", "b")).toEqual({ lowerOpen: false, upperOpen: true });
});
