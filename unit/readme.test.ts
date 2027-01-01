/** Which file is the readme that a fetched or unpacked project shows at its first opening */
import { beforeEach, describe, expect, it } from "vitest";
import type { ProjectFile } from "../app/js/zip/paths.ts";
import { chooseReadme } from "../app/js/zip/readme.ts";
import { isReadOnly, ProjectStore, readStored } from "../app/js/zip/store.ts";
import { FakeLocks, FakeStorage } from "./support/fake_storage";

describe("the readme of a project", () => {
    it("is taken in the order md, markdown, mdown, txt, rst, no ending; only Markdown is shown with a preview", () => {
        const all = ["README", "README.rst", "README.txt", "README.mdown", "README.markdown", "README.md"];
        const order = ["README.md", "README.markdown", "README.mdown", "README.txt", "README.rst", "README"];
        const chosen: (string | undefined)[] = [];
        let left = all;
        while (left.length > 0) {
            const readme = chooseReadme(left);
            chosen.push(readme?.name);
            expect(readme?.preview, readme?.name).toBe(/\.(md|markdown|mdown)$/.test(readme?.name ?? ""));
            left = left.filter((name) => name !== readme?.name);
        }
        expect(chosen).toEqual(order);
    });

    it("is found without regard to case, and returned as it is written", () => {
        expect(chooseReadme(["a.js", "ReadMe.MD"])).toEqual({ name: "ReadMe.MD", preview: true });
        expect(chooseReadme(["readme"])).toEqual({ name: "readme", preview: false });
        expect(chooseReadme(["Readme.TXT", "readme.RST"])).toEqual({ name: "Readme.TXT", preview: false });
        // The order of the list that is given does not matter
        expect(chooseReadme(["readme.txt", "README.Markdown"])).toEqual({ name: "README.Markdown", preview: true });
    });

    it("of names that differ only by case, is the one that sorts first", () => {
        expect(chooseReadme(["readme.md", "Readme.md", "README.md"])?.name).toBe("README.md");
        expect(chooseReadme(["readme.md", "ReadMe.md", "Readme.md"])?.name).toBe("ReadMe.md");
        // A better ending still wins over a name that sorts first
        expect(chooseReadme(["README.txt", "readme.md"])?.name).toBe("readme.md");
    });

    it("is nothing else: no other name, no other ending, nothing in a folder", () => {
        for (const names of [[], ["index.html"], ["README.md.txt"], ["README.html"], ["READ_ME.md"], ["docs/README.md"], ["/README.md"], ["README.md/"], [" README.md"], ["README.md "],
            ["README.MD.bak"], ["xREADME.md"], ["README."], ["readme.adoc"]]) {
            expect(chooseReadme(names), names.join()).toBeNull();
        }
    });

    it("takes any iterable, once", () => {
        expect(chooseReadme(new Set(["b", "README.rst"]))).toEqual({ name: "README.rst", preview: false });
        expect(chooseReadme((function* () {
            yield "README.txt";
            yield "README";
        })())).toEqual({ name: "README.txt", preview: false });
    });
});

describe("the note that a project has not been opened yet", () => {
    const file = (path: string, content = path): ProjectFile => ({ path, read: async () => new TextEncoder().encode(content) });
    const GITHUB = { kind: "github", owner: "o", repo: "repo", ref: "", commit: "c" } as const;
    let storage: FakeStorage;
    let store: ProjectStore;
    // One for all tabs, as in a browser
    let locks: FakeLocks;
    const open = () => ProjectStore.open(storage as unknown as FileSystemDirectoryHandle, locks);

    beforeEach(async () => {
        storage = new FakeStorage();
        locks = new FakeLocks();
        store = await open();
    });

    async function written(id: string): Promise<Record<string, unknown>> {
        const project = await (await storage.getDirectoryHandle("zip-projects")).getDirectoryHandle(id);
        return JSON.parse(await (await (await project.getFileHandle("project.json")).getFile()).text()) as Record<string, unknown>;
    }

    it("is in the record of a project made of a zip or of a repository, and not of one that was made new", async () => {
        const zip = await store.create([file("README.md")], "site.zip", { kind: "zip", name: "site.zip" });
        const fetched = await store.create([file("README.md")], "repo", GITHUB, null, true);
        const made = await store.create([file("README.md")], "notes", { kind: "new" });
        const named = await store.createNamed([file("README.md")], "more notes");
        expect([zip, fetched, made, named].map((record) => record.firstOpening)).toEqual([true, true, undefined, undefined]);
        expect(await written(zip.id)).toMatchObject({ firstOpening: true });
        expect(await written(fetched.id)).toMatchObject({ firstOpening: true });
        expect(await written(made.id)).not.toHaveProperty("firstOpening");
        expect(await written(named.id)).not.toHaveProperty("firstOpening");
    });

    it("is taken away once, also for another tab, and that is no change of the files", async () => {
        const { id } = await store.create([file("README.md")], "repo", GITHUB, null, true);
        const other = await open();
        const [first, second] = await Promise.all([store.endFirstOpening(id), other.endFirstOpening(id)]);
        expect([first, second].filter((record) => record !== null)).toHaveLength(1);
        const taken = (first ?? second)!;
        expect(taken).not.toHaveProperty("firstOpening");
        expect(taken).toMatchObject({ id, revision: 0, changed: null, saved: null });
        expect(await written(id)).not.toHaveProperty("firstOpening");
        expect(await store.endFirstOpening(id)).toBeNull();
        expect(await (await open()).endFirstOpening(id)).toBeNull();
        expect((await store.get(id)).firstOpening).toBeUndefined();
    });

    it("is taken away from a read-only project too, which stays read only", async () => {
        const { id } = await store.create([file("README.md")], "repo", GITHUB, null, true, true);
        const taken = await store.endFirstOpening(id);
        expect(taken && isReadOnly(taken)).toBe(true);
        expect(await written(id)).toMatchObject({ readOnly: true, revision: 0 });
        expect(await written(id)).not.toHaveProperty("firstOpening");
    });

    it("a project from before there was the note has none: it is never taken for one that was not opened", async () => {
        const { id } = await store.create([file("README.md")], "repo", GITHUB, null, true);
        const { firstOpening, ...old } = await written(id);
        expect(firstOpening).toBe(true);
        await storage.put(`zip-projects/${id}/project.json`, JSON.stringify(old));
        expect((await store.get(id)).firstOpening).toBeUndefined();
        expect(await store.endFirstOpening(id)).toBeNull();
        // Only exactly true counts
        for (const other of [false, "true", 1, null]) {
            await storage.put(`zip-projects/${id}/project.json`, JSON.stringify({ ...old, firstOpening: other }));
            expect(await store.endFirstOpening(id), String(other)).toBeNull();
        }
        expect(readStored(old, id)).not.toBeNull();
    });

    it("a project that is gone rejects, as with anything else that is asked about it", async () => {
        await expect(store.endFirstOpening("0b0e1c5a-1234-4abc-8def-000000000001")).rejects.toMatchObject({ code: "unknown-project" });
    });
});
