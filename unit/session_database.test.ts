/** The symbol database of a shared session is not brought back by an open that was under way when the project was forgotten */
import { beforeEach, expect, it, vi } from "vitest";
import { projectDatabaseName, projectMarker } from "../app/js/fs/session_address.ts";

const URL = "aceedit:one";
const open = vi.fn();
const remove = vi.fn(async () => {});
vi.mock("../app/dep/zedb.js", () => ({ default: { open, delete: remove } }));
vi.mock("../app/js/lib/options.js", () => ({ default: { get: () => URL } }));
const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => kept.get(key) ?? null } });

const { default: dbPlugin } = await import("../app/js/db.js");
const { instantiate } = await import("./plugin");
const schema = { _meta: { keyPath: "key" } };

beforeEach(() => {
    kept.clear();
    vi.clearAllMocks();
});

/** An editor whose database is being opened; the test says when it is open */
async function opening() {
    kept.set(projectMarker("one"), "");
    let finish!: () => void;
    const connection = {
        close: vi.fn(),
        getObjectStoreNames: () => ({ contains: () => true }),
        readStore: () => ({ get: async () => ({ key: "meta", schema }) }),
        writeStore: () => ({ put: async () => {} })
    };
    open.mockReturnValueOnce(new Promise((resolve) => finish = () => resolve(connection)));
    const emit = vi.fn();
    let changed!: (config: unknown) => void;
    const db = await instantiate(dbPlugin, "db", {}, { eventbus: { declare() {}, emit, on: (_: string, handler: typeof changed) => changed = handler } });
    db.hook();
    changed({ getDatabases: () => schema });
    expect(open).toHaveBeenCalledOnce();
    return { db, emit, connection, finish };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

it("closes and deletes it again if the project has gone meanwhile", async () => {
    const { db, emit, connection, finish } = await opening();
    kept.clear();
    finish();
    await settle();
    expect(connection.close).toHaveBeenCalledOnce();
    expect(remove.mock.calls).toEqual([[projectDatabaseName(URL)]]);
    expect(connection.close.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]!);
    expect(emit).not.toHaveBeenCalled();
    expect(db.get()).toBeUndefined();
});

it("uses it otherwise", async () => {
    const { db, emit, connection, finish } = await opening();
    finish();
    await settle();
    expect(remove).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith("dbavailable", connection);
    expect(db.get()).toBe(connection);
});
