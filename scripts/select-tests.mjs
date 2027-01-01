#!/usr/bin/env node
// Which browser tests a quick run needs, from the files that changed.
//
//     node scripts/select-tests.mjs <base commit> <head commit>
//     node scripts/select-tests.mjs --files <path> <path> ...
//
// Prints one line: `full` when only the whole suite will do, otherwise the
// spec files to run, separated by spaces (never empty: the fixed set is always
// in it). Used by .github/workflows/release.yml for pushes to `quick-request`.
//
// The rule of thumb: a quick run may miss a fault in an area that the change
// did not touch; it must never be the only run before a release. So anything
// that decides what is served, how it is built, or how the sites are kept
// apart asks for the whole suite, and so does any path nobody has listed here.
import { execFileSync } from "node:child_process";

/** Always run: that the editor starts, what a first load costs, and the walls between the sites */
export const ALWAYS = ["smoke", "first_load", "security", "isolation"];

/** A change here is a change to what is served or how it is tested: the whole suite */
export const FULL = [
    /^app\/security_headers\.ts$/,
    /^app\/deployment\.ts$/,
    /^app\/(sandbox|serve|ace)_files\.ts$/,
    /^app\/js\/sandbox\//,
    /^app\/sandbox\//,
    /^app\/serve\//,
    /^app\/[^/]+\.html$/,
    /^app\/config\//,
    /^app\/dep\//,
    /^app\/js\/boot\.js$/,
    /^app\/js\/plugins\.js$/,
    /^(vite|vitest|playwright)\.config\.ts$/,
    /^tsconfig\.json$/,
    /^package(-lock)?\.json$/,
    /^wrangler[^/]*\.jsonc$/,
    /^\.github\//,
    /^scripts\//,
    /^\.gitmodules$/,
    // Helpers that most specs use
    /^tests\/(extension|fixtures|helpers|support)[^/]*\.ts$/
];

/**
 * Nothing in the browser depends on these. The unit tests always run, all of
 * them, also in a quick run: they are what covers the relay (unit/relay_*).
 */
export const NONE = [
    // Before FULL, which has the other wrangler files: the editor does not use this relay yet
    /^relay\//,
    /^wrangler\.relay\.jsonc$/,
    // Documents only, at any depth: the design documents (docs/*.md and folders below) and
    // whatever notes a tree keeps beside them. The unit tests read some of them (the test
    // vectors of the session protocol), and they always run
    /^docs\//,
    /^[^/]+\.md$/,
    // Says that a tree is the public one; only unit/public_tree.test.ts reads it
    /^PUBLIC-TREE$/,
    // But for the made-up repository, which the specs of GitHub repositories use too
    /^unit\/(?!support\/github_repo\.ts$)/,
    /^legacy\//,
    /^promo\//,
    /^LICENSE$/,
    /^\.gitignore$/
];

const SHARED = ["shared_sessions", "shared_live", "shared_join", "shared_folder", "shared_cursors", "shared_hosting"];

/** Areas of the editor and the specs that cover them. The first match wins */
export const AREAS = [
    [/^app\/js\/session\//, SHARED],
    [/^app\/js\/fs\/session_dialog\.ts$/, [...SHARED, "ace", "browser_project", "zip_project", "zip_save"]],
    [/^app\/js\/fs\/session_/, [...SHARED, "ace"]],
    [/^app\/js\/(session_projects|shared_session_commands)\.ts$/, SHARED],
    [/^tests\/(session_relay|hosting)\.ts$/, SHARED],
    [/^unit\/support\/github_repo\.ts$/, ["github_repository", "github_private", "read_only_project", "first_readme"]],
    [/^tests\/zip_files\.ts$/, ["browser_project", "zip_project", "zip_save", "github_repository", "github_private", "read_only_project", "first_readme"]],
    // The project "static" needs it too, but a quick run has the project "built" only
    [/^tests\/wrangler_dev\.ts$/, ["static_sites"]],
    [/^app\/js\/db\.js$/, ["shared_sessions", "marks"]],
    [/^app\/js\/(session_manager|editor|handlers)\.js$/, ["ace", "handlers", "data-safety", "marks", "checking", "shared_live", "local-folder", "tree_menu", "read_only_project", "first_readme"]],
    [/^app\/js\/lib\/undo_step\.js$/, ["ace", "shared_live"]],
    [/^app\/js\/zip\//, ["browser_project", "zip_project", "zip_save", "github_repository", "github_private", "read_only_project", "first_readme"]],
    [/^app\/js\/(zip_commands|fs\/zip_[a-z]+)\.ts$/, ["browser_project", "zip_project", "zip_save", "github_repository", "github_private", "read_only_project", "first_readme"]],
    [/^app\/js\/dnd\.js$/, ["browser_project", "zip_project", "zip_save", "local-folder", "read_only_project"]],
    [/^app\/js\/fs\/local\.ts$/, ["local-folder", "data-safety", "device-faults", "local-folder-performance", "browser_project", "zip_project", "zip_save", "read_only_project", "first_readme"]],
    [/^app\/js\/fs\/local_(folders|gate)\.ts$/, ["local-folder", "data-safety", "device-faults", "local-folder-performance", "browser_project", "zip_project", "zip_save", "read_only_project", "first_readme"]],
    [/^app\/js\/fs\//, ["local-folder", "data-safety", "device-faults", "local-folder-performance"]],
    [/^app\/js\/(file|project|history[^/]*)\.js$/, ["local-folder", "data-safety", "first_run", "shared_sessions", "recent_entry_race", "tree_menu", "browser_project", "zip_project", "zip_save", "read_only_project"]],
    [/^app\/js\/preferences\//, ["preferences", "preferences_key", "shared_join"]],
    [/^app\/js\/(open_ui|fs_picker)\.js$/, ["first_run", "command_box", "local-folder", "shared_sessions", "shared_join", "browser_project", "zip_project", "zip_save", "github_repository", "github_private", "picker_delete"]],
    [/^app\/js\/(first_run|lib\/install)\.ts$/, ["first_run", "install", "manifest"]],
    [/^app\/js\/lib\/(filter_list|modal)[^/]*$/, ["command_box", "first_run", "preferences", "shared_sessions", "shared_join", "serve", "browser_project", "zip_save", "modal_focus_ring", "picker_delete"]],
    [/^app\/js\/(tree|menu)\.(js|ts)$/, ["traditional", "menu", "layout", "shared_folder", "tree_menu", "tree_menu_after_escape", "tree_menu_preload", "shared_hosting", "read_only_project"]],
    [/^app\/js\/lib\/updated\.ts$/, ["browser_project"]],
    [/^app\/js\/lib\/menu/, ["traditional", "menu", "layout", "tree_menu", "tree_menu_after_escape", "tree_menu_preload", "modal_focus_ring", "read_only_project"]],
    // The path labels over the editors, and what is shown in them
    [/^app\/js\/title_bar\.js$/, ["title_bar_labels", "layout", "checking", "shared_sessions", "shared_live", "shared_join", "tree_menu", "read_only_project"]],
    [/^app\/js\/(goto|command|keys)\.js$/, ["command_box", "global_keys", "preferences_key", "shared_folder", "read_only_project"]],
    [/^app\/js\/(theme|preview)\.js$/, ["preview_theme", "preferences", "tree_menu", "first_readme"]],
    [/^app\/js\/(config|complete|modes)\.js$/, ["checking", "marks", "preferences", "ace"]],
    [/^app\/js\/(serve|static_server)/, ["serve", "serve_editor", "serve_network", "serve_popup", "serve_reload", "tree_menu", "read_only_project"]],
    [/^app\/css\//, ["layout", "traditional", "preview_theme", "preferences", "shared_join"]],
    [/^app\/types\//, []],
    [/^app\/manual\//, []]
];

/**
 * @param {string[]} files paths from the root of the repository
 * @returns {"full" | string[]} spec files, sorted
 */
export function select(files) {
    const specs = new Set(ALWAYS);
    for (const file of files) {
        if (NONE.some((rule) => rule.test(file))) {
            continue;
        }
        if (FULL.some((rule) => rule.test(file))) {
            return "full";
        }
        const own = /^tests\/([^/]+)\.spec\.ts$/.exec(file);
        if (own) {
            specs.add(own[1]);
            continue;
        }
        const area = AREAS.find(([rule]) => rule.test(file));
        if (!area) {
            // Nobody has said which tests cover it
            return "full";
        }
        area[1].forEach((spec) => specs.add(spec));
    }
    return [...specs].sort().map((spec) => `tests/${spec}.spec.ts`);
}

function main(args) {
    let files;
    if (args[0] === "--files") {
        files = args.slice(1);
    } else if (args.length === 2) {
        files = execFileSync("git", ["diff", "--name-only", args[0], args[1]], { encoding: "utf8" }).split("\n").filter(Boolean);
    } else {
        console.error("usage: select-tests.mjs <base> <head> | --files <path>...");
        process.exit(2);
    }
    const chosen = select(files);
    console.log(chosen === "full" ? "full" : chosen.join(" "));
}

if (import.meta.url === `file://${process.argv[1]}`) {
    main(process.argv.slice(2));
}
