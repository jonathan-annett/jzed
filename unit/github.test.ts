import { expect, test, vi } from "vitest";

// A stand-in for the IndexedDB wrapper
const records = new Map<string, any>();
const store = {
    get: async (id: string) => records.get(id),
    put: async (record: any) => void records.set(record.id, record),
    delete: async (id: string) => void records.delete(id)
};
vi.mock("../app/dep/zedb.js", () => ({
    default: { open: async () => ({ readStore: () => store, writeStore: () => store }) }
}));
vi.useFakeTimers();

const { default: githubFs } = await import("../app/js/fs/github.js");
const { instantiate } = await import("./plugin");

const create = () =>
    instantiate(githubFs, "fs", { repo: "a/b", branch: "main" }, {
        history: { pushProject() {} },
        local_store: { get: async () => "token" }
    });

test("text beyond Latin-1 is stored as UTF-8 and read back", async () => {
    const fs = await create();
    const text = "héllo 中文 🎉";
    await fs.writeFile("/a", text);
    await expect(fs.readFile("/a")).resolves.toBe(text);
    // This is what goes into the commit
    expect(Buffer.from(records.get("/a").content, "base64").toString("utf8")).toBe(text);
});

test("a locally deleted file reads as not existing", async () => {
    const fs = await create();
    records.set("/gone", { id: "/gone", status: "deleted" });
    await expect(fs.readFile("/gone")).rejects.toBe(404);
});
