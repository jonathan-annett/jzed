/** Copies of unsaved text */
import { expect, test } from "vitest";
import type { RecoveryCopy } from "../app/types/fs";
import { discardRecovery, recoveryStore, type RecoveryOverflow, type SimpleStorage } from "../app/js/fs/recovery.ts";

function setup(quota = 1000) {
    const items = new Map<string, string>();
    const storage: SimpleStorage = {
        getItem: (key) => items.get(key) ?? null,
        setItem: (key, value) => {
            if (value.length > quota) {
                throw new DOMException("full", "QuotaExceededError");
            }
            items.set(key, value);
        },
        removeItem: (key) => void items.delete(key),
        key: (i) => [...items.keys()][i] ?? null,
        get length() {
            return items.size;
        }
    };
    const large = new Map<string, RecoveryCopy>();
    const overflow: RecoveryOverflow = {
        put: async (key, copy) => void large.set(key, copy),
        delete: async (key) => void large.delete(key),
        all: async (prefix) => [...large].filter(([key]) => key.startsWith(prefix))
    };
    return { storage, overflow, items, large };
}

test("a tab removes only its own copy; every copy of the project is listed", async () => {
    const { storage, overflow } = setup();
    const one = recoveryStore(storage, overflow, "p", "tab1");
    const two = recoveryStore(storage, overflow, "p", "tab2");
    const other = recoveryStore(storage, overflow, "q", "tab1");
    one.keep("/a", "from one", "base");
    two.keep("/a", "from two", undefined);
    other.keep("/a", "other project", "base");
    one.drop("/a");
    expect((await one.list()).map((copy) => copy.text)).toEqual(["from two"]);
    await two.discard((await two.list())[0]!);
    expect(await one.list()).toEqual([]);
});

test("a copy too large for localStorage goes to the other store, and replaces the older one", async () => {
    const { storage, overflow, items, large } = setup(200);
    const store = recoveryStore(storage, overflow, "p", "t");
    store.keep("/a", "small", "b");
    store.keep("/a", "x".repeat(500), "b");
    expect(items.size).toBe(0);
    expect((await store.list())[0]!.text).toHaveLength(500);
    store.drop("/a");
    expect(large.size).toBe(0);
});

test("forgetting a project removes its copies", async () => {
    const { storage, overflow, items, large } = setup(200);
    const store = recoveryStore(storage, overflow, "p", "t");
    store.keep("/a", "x", "b");
    store.keep("/b", "x".repeat(500), "b");
    await discardRecovery(storage, overflow, "p");
    expect(items.size + large.size).toBe(0);
});
