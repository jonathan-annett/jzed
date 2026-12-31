/** The choice of browser tests for a quick run (scripts/select-tests.mjs) */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALWAYS, AREAS, select } from "../scripts/select-tests.mjs";

const spec = (name: string) => `tests/${name}.spec.ts`;

describe("the browser tests of a quick run", () => {
    it("names only spec files that exist", () => {
        const named = new Set<string>([...ALWAYS, ...(AREAS as [RegExp, string[]][]).flatMap(([, specs]) => specs)]);
        for (const name of named) {
            expect(existsSync(spec(name)), name).toBe(true);
        }
    });

    it("always has the fixed set, also when nothing in the browser changed", () => {
        expect(select(["docs/x.md", "README.md", "unit/a.test.ts"])).toEqual((ALWAYS as string[]).map(spec).sort());
    });

    it("asks for nothing more when only documents changed, wherever they are under docs/", () => {
        const always = (ALWAYS as string[]).map(spec).sort();
        for (const file of ["docs/static-server.md", "docs/sandbox-isolation.md", "docs/contracts.md", "docs/remote/notes.md",
            "docs/notes/of/any/depth.md", "CHANGELOG.md", "PUBLIC-TREE"]) {
            expect(select([file]), file).toEqual(always);
        }
        // A document elsewhere is not known to be one
        expect(select(["app/open/notes.md"])).toBe("full");
    });

    it("adds the specs of the area that changed, and a changed spec itself", () => {
        const chosen = select(["app/js/session/provider.ts", "tests/marks.spec.ts"]) as string[];
        expect(chosen).toEqual(expect.arrayContaining([spec("shared_sessions"), spec("shared_live"), spec("shared_join"), spec("shared_folder"), spec("marks"), spec("security")]));
        expect(chosen).not.toContain(spec("serve"));
    });

    it.each([
        "app/security_headers.ts", "app/deployment.ts", "app/sandbox_files.ts", "app/js/sandbox/zed/session.ts", "app/serve/worker.ts",
        "package-lock.json", ".github/workflows/release.yml", "scripts/release.sh", "playwright.config.ts", "wrangler.sandbox.jsonc", "tests/extension.ts"
    ])("asks for the whole suite when %s changed", (file) => {
        expect(select(["app/js/session/provider.ts", file])).toBe("full");
    });

    it("leaves the relay to the unit tests, which always run", () => {
        const always = (ALWAYS as string[]).map(spec).sort();
        expect(select(["relay/room.ts", "relay/tsconfig.json", "wrangler.relay.jsonc", "unit/relay_worker.test.ts", "unit/support/relay_cases.ts"])).toEqual(always);
        // Not the other Workers
        for (const file of ["wrangler.jsonc", "wrangler.serve.jsonc", "wrangler.sandbox.jsonc", "app/relay/x.ts"]) {
            expect(select([file]), file).toBe("full");
        }
    });

    it("runs the spec of zip projects for all of their code", () => {
        for (const file of ["app/js/zip/read.ts", "app/js/zip_commands.ts", "app/js/fs/zip_address.ts", "app/js/fs/zip_plugin.ts", "app/js/fs/zip_choose.ts", "app/js/dnd.js",
            "app/js/open_ui.js", "app/js/fs/local.ts", "app/js/fs/local_folders.ts", "app/js/zip/save_dialog.ts", "app/js/zip/new_dialog.ts", "tests/zip_files.ts"]) {
            expect(select([file]), file).toEqual(expect.arrayContaining([spec("browser_project"), spec("zip_project"), spec("zip_save")]));
        }
    });

    it("runs the spec of repositories from GitHub for their code, and for the code of browser projects that they use", () => {
        for (const file of ["app/js/zip/github_fetch.ts", "app/js/zip/github_open_dialog.ts", "app/js/zip/store.ts", "app/js/zip/work_dialog.ts", "app/js/zip_commands.ts",
            "app/js/fs/zip_choose.ts", "app/js/open_ui.js", "tests/zip_files.ts"]) {
            expect(select([file]), file).toEqual(expect.arrayContaining([spec("github_repository")]));
        }
        expect(select(["app/js/zip/github_listing.ts"])).toEqual(expect.arrayContaining([spec("browser_project"), spec("zip_project")]));
    });

    it("runs the spec of private repositories for the token, its dialogs, and everything that the spec of public ones runs for", () => {
        for (const file of ["app/js/zip/github_token.ts", "app/js/zip/github_token_dialog.ts", "app/js/zip/github_fetch.ts", "app/js/zip/github_open_dialog.ts", "app/js/zip/store.ts",
            "app/js/zip/work_dialog.ts", "app/js/zip_commands.ts", "app/js/fs/zip_choose.ts", "app/js/open_ui.js", "tests/zip_files.ts", "unit/support/github_repo.ts"]) {
            expect(select([file]), file).toEqual(expect.arrayContaining([spec("github_private"), spec("github_repository")]));
        }
        expect(select(["tests/github_private.spec.ts"])).toEqual(expect.arrayContaining([spec("github_private")]));
        // Any other file of the unit tests still runs no spec of its own
        expect(select(["unit/github_token.test.ts", "unit/support/fake_storage.ts"])).toEqual(select(["unit/zip_store.test.ts"]));
    });

    it("runs the spec of read-only projects for the store and the sign, and for everything in the editor that it stops", () => {
        for (const file of ["app/js/zip/store.ts", "app/js/zip/project.ts", "app/js/zip/indicator.ts", "app/js/zip/github_open_dialog.ts", "app/js/zip_commands.ts",
            "app/js/fs/local.ts", "app/js/session_manager.js", "app/js/command.js", "app/js/menu.ts", "app/js/tree.js", "app/js/lib/menu_tree_items.ts", "app/js/file.js",
            "app/js/dnd.js", "app/js/title_bar.js", "app/js/static_server.ts", "tests/zip_files.ts", "unit/support/github_repo.ts"]) {
            expect(select([file]), file).toEqual(expect.arrayContaining([spec("read_only_project")]));
        }
        expect(select(["tests/read_only_project.spec.ts"])).toEqual(expect.arrayContaining([spec("read_only_project")]));
    });

    it("runs the spec of the readme at a first opening for the record, the session manager, the preview, and what fetches or unpacks", () => {
        for (const file of ["app/js/zip/readme.ts", "app/js/zip/store.ts", "app/js/zip/project.ts", "app/js/zip/open_dialog.ts", "app/js/zip/github_make.ts", "app/js/fs/local.ts",
            "app/js/session_manager.js", "app/js/handlers.js", "app/js/preview.js", "app/js/zip_commands.ts", "tests/zip_files.ts", "unit/support/github_repo.ts"]) {
            expect(select([file]), file).toEqual(expect.arrayContaining([spec("first_readme")]));
        }
        expect(select(["tests/first_readme.spec.ts"])).toEqual(expect.arrayContaining([spec("first_readme")]));
        expect(select(["unit/readme.test.ts"])).toEqual(select(["unit/zip_store.test.ts"]));
    });

    it("runs the specs of the path labels and of the dialogs' focus ring for their code", () => {
        expect(select(["app/js/title_bar.js"])).toEqual(expect.arrayContaining([spec("title_bar_labels"), spec("checking"), spec("shared_live")]));
        for (const file of ["app/js/lib/modal.ts", "app/js/lib/menu_context.ts"]) {
            expect(select([file]), file).toEqual(expect.arrayContaining([spec("modal_focus_ring")]));
        }
    });

    it("asks for the whole suite for a file that nobody has listed", () => {
        expect(select(["app/js/something_new.js"])).toBe("full");
        expect(select(["somewhere/else.txt"])).toBe("full");
    });
});
