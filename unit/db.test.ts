import { afterEach, beforeEach, expect, test, vi } from "vitest";

const open = vi.fn();
const remove = vi.fn(() => Promise.resolve());
vi.mock("../app/dep/zedb.js", () => ({ default: { open, delete: remove } }));
vi.mock("../app/js/lib/options.js", () => ({ default: { get: () => "scratch:" } }));

const { default: dbPlugin } = await import("../app/js/db.js");
const { instantiate } = await import("./plugin");

const schema = { _meta: { keyPath: "key" }, symbols: { keyPath: "id" } };

/** A stand-in for an open zedb database, with or without its `_meta` store */
function fakeDb(hasMeta: boolean) {
    return {
        close: vi.fn(),
        getObjectStoreNames: () => ({ contains: (name: string) => hasMeta && name === "_meta" }),
        readStore: () => ({ get: () => Promise.resolve({ key: "meta", schema }) }),
        writeStore: () => ({ put: () => Promise.resolve() })
    };
}

function fakeEventbus() {
    const handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
    const emitted: [string, unknown][] = [];
    return {
        emitted,
        declare() {},
        on(name: string, handler: (...args: unknown[]) => void) {
            (handlers[name] ??= []).push(handler);
        },
        emit(name: string, arg: unknown) {
            emitted.push([name, arg]);
            (handlers[name] ?? []).forEach((handler) => handler(arg));
        }
    };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    vi.useRealTimers();
    open.mockReset();
    remove.mockClear();
});

test("a database that is being recreated is never announced as available", async () => {
    const stale = fakeDb(false); // no _meta store: it gets deleted and recreated
    const fresh = fakeDb(true);
    open.mockReturnValueOnce(Promise.resolve(stale)).mockReturnValueOnce(Promise.resolve(fresh));

    const eventbus = fakeEventbus();
    const db = await instantiate(dbPlugin, "db", {}, { eventbus });
    db.hook();
    eventbus.emit("configchanged", { getDatabases: () => schema });

    // The first open finds the stale database and schedules the recreation
    await vi.advanceTimersByTimeAsync(500);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(eventbus.emitted.filter(([name]) => name === "dbavailable")).toEqual([]);
    expect(db.get()).toBeUndefined();

    // The recreated one is announced, once, with a real database
    await vi.advanceTimersByTimeAsync(1500);
    expect(eventbus.emitted.filter(([name]) => name === "dbavailable")).toEqual([["dbavailable", fresh]]);
    expect(db.get()).toBe(fresh);
});
