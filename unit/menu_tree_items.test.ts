import { describe, expect, it } from "vitest";
import { treeMenuItems, type TreeMenuContext, type TreeTarget } from "../app/js/lib/menu_tree_items.ts";

const context = (extra: Partial<TreeMenuContext> = {}): TreeMenuContext =>
    ({ fs: {}, hasCommand: () => true, hasPreview: () => false, serveRefusal: () => null, ...extra });
const file: TreeTarget = { kind: "file", path: "/a" };
const folder: TreeTarget = { kind: "folder", path: "/d" };
const root: TreeTarget = { kind: "root", path: "" };
const usable = (target: TreeTarget, c = context()) => treeMenuItems(target, c).filter((i) => i.action && !i.reason).map((i) => i.action);
const all = (target: TreeTarget, c = context()) => treeMenuItems(target, c).flatMap((i) => i.action ? [i.action] : []);

describe("the entries of the tree's context menu", () => {
    it("are by the kind of entry, all usable where nothing is refused", () => {
        expect(usable(file)).toEqual(["open", "split", "rename", "delete", "copy-path"]);
        expect(usable(folder)).toEqual(["new", "delete-folder", "copy-path"]);
        expect(usable(root)).toEqual(["new", "serve"]);
    });

    it("leave out what there is no command for", () => {
        const none = context({ hasCommand: () => false });
        expect(all(file, none)).toEqual(["open", "rename", "delete", "copy-path"]);
        expect(all(folder, none)).toEqual(["new", "copy-path"]);
        expect(all(root, none)).toEqual(["new"]);
    });

    it("have the preview after the split, for a file with one", () => {
        const c = context({ hasPreview: (path) => path === "/a" });
        expect(usable(file, c)).toEqual(["open", "split", "preview", "rename", "delete", "copy-path"]);
        expect(all({ kind: "file", path: "/b" }, c)).not.toContain("preview");
        expect(all(folder, context({ hasPreview: () => true }))).not.toContain("preview");
        expect(all(file, { ...c, hasCommand: (name) => name !== "Split:Preview" })).not.toContain("preview");
    });

    it("disable what the backend refuses, with its sentence", () => {
        const c = context({ fs: { refuses: { delete: "no delete", rename: "no rename" } } });
        expect(usable(file, c)).toEqual(["open", "split", "copy-path"]);
        expect(usable(folder, c)).toEqual(["new", "copy-path"]);
        expect(all(file, c)).toContain("delete");
        expect(treeMenuItems(file, c).find((i) => i.action === "rename")?.reason).toBe("no rename");
        expect(usable(root, context({ fs: { refuses: { write: "read-only" } } }))).toEqual(["serve"]);
    });

    it("disable what needs the file opened when it can only be listed", () => {
        const binary = context({ fs: { listedOnly: () => ({ note: "not text" }) }, hasPreview: () => true });
        expect(usable(file, binary)).toEqual(["delete", "copy-path"]);
        expect(usable(file, context({ fs: { listedOnly: () => ({ note: null }) } }))).toContain("open");
    });

    it("say why the project cannot be served", () => {
        expect(treeMenuItems(root, context({ serveRefusal: () => "because" })).at(-1)?.reason).toBe("because");
    });
});
