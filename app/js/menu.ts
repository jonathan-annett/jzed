/**
 * The menu bar of the traditional layout. The bar itself
 * (`lib/menu_bar.ts`) is loaded only when the menu bar is on.
 *
 * F10 puts the keyboard on the bar (the browser lets a page have it), unless
 * the configuration binds that key to a command. "Window:Menu Bar" does the
 * same from the command prompt.
 */
import type { ZedPlugin } from "../types/services";
import { showCommandFailure } from "./lib/command_failure.ts";
import { isProjectFile } from "./lib/internal_docs.ts";
import type { MenuBar, MenuBarContext } from "./lib/menu_bar.ts";
import { alternatives, normalizeCombo, platformOf } from "./lib/reserved_keys.ts";
import { debug } from "./lib/debug_log.ts";

const NAME = "Window:Menu Bar";
/**
 * Set while the last configuration had the menu bar on, so that the next start
 * can fetch the bar beside everything else instead of after the configuration.
 */
const LAST_SHOWN = "jzed:menu-bar";
/** Entries that would treat an internal document as a file. */
const FILE_ONLY = ["File:Delete", "File:Rename"];

const plugin: ZedPlugin<"eventbus" | "command" | "config" | "editor" | "keys", "menu"> = (options, imports, register) => {
    const { eventbus, command, config, editor, keys } = imports;
    let bar: MenuBar | null = null;
    let loading: Promise<MenuBar | null> | null = null;
    let wanted = false;
    let observer: ResizeObserver | null = null;
    /** A project was opened in this tab: another application owns the page. */
    let superseded = false;

    const api = { disabled: false, hook };

    const context: MenuBarContext = {
        stateOf(name) {
            const session = editor.getActiveEditor().getSession();
            const spec = command.lookup(name);
            if (!spec || !command.isVisible(session, spec)) {
                return null;
            }
            const reason = spec.refusal?.() ?? command.readOnlyRefusal(spec, editor.getActiveEditor()) ?? undefined;
            return {
                key: command.identifyCurrentKey(name),
                disabled: !!reason || FILE_ONLY.includes(name) && !isProjectFile(session.filename), reason
            };
        },
        run(name) {
            const edit = editor.getActiveEditor();
            void command.exec(name, edit, edit.getSession());
        },
        restoreFocus(previous) {
            if (previous?.isConnected && previous !== document.body) {
                previous.focus();
            } else {
                editor.getActiveEditor().focus();
            }
        },
        enabled: () => !api.disabled
    };

    function load(): Promise<MenuBar | null> {
        loading ??= Promise.all([import("./lib/menu_bar.ts"), import("./lib/menu_items.ts")])
            .then(([{ createMenuBar }, { default: items }]) => {
                if (superseded) {
                    return null;
                }
                bar = createMenuBar(items, context);
                bar.element.hidden = !wanted;
                document.body.append(bar.element);
                // The bar takes a second line where the window is narrow
                observer = new ResizeObserver(() => {
                    const height = bar!.element.offsetHeight;
                    if (height) {
                        document.documentElement.style.setProperty("--menu-height", height + "px");
                        editor.resizeEditors();
                    }
                });
                observer.observe(bar.element);
                return bar;
            }).catch((error: unknown) => {
                // For example, a new version of the editor has replaced the file
                console.error("Could not load the menu bar:", error);
                loading = null;
                return null;
            });
        return loading;
    }

    function setShown(shown: boolean): void {
        wanted = shown;
        if (shown) {
            localStorage.setItem(LAST_SHOWN, "1");
        } else {
            localStorage.removeItem(LAST_SHOWN);
        }
        const wrapper = document.querySelector("#editor-wrapper-wrapper");
        if (wrapper && wrapper.classList.contains("top-menu") !== shown) {
            // At once, so that nothing jumps when the bar arrives
            wrapper.classList.toggle("top-menu", shown);
            editor.resizeEditors();
        }
        if (shown) {
            debug("Showing menus");
            void load().then((loaded) => {
                if (loaded) {
                    loaded.element.hidden = !wanted;
                }
            });
        } else if (bar) {
            bar.leave();
            bar.element.hidden = true;
        }
    }

    function boundByConfiguration(key: string): boolean {
        const platform = platformOf(navigator);
        const combo = normalizeCombo(key);
        return Object.values(keys.getCommandKeys()).some((binding) =>
            alternatives(binding, platform).some((other) => normalizeCombo(other) === combo));
    }

    /** A question, the file prompt or a dialog has the keyboard. */
    const busy = () => !!document.querySelector("[data-editor-modal], #goto, #dialog, .security-dialog, .modal-view");

    function onKey(event: KeyboardEvent): void {
        if (event.key !== "F10" || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
                !event.isTrusted || !wanted || !bar || api.disabled || busy() || boundByConfiguration("F10")) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (bar.active()) {
            bar.leave();
        } else {
            bar.enter();
        }
    }

    function hook(): void {
        window.addEventListener("keydown", onKey, true);
        eventbus.on("configchanged", () => setShown(!!config.getPreference("showMenus")));
        eventbus.on("urlchanged", () => {
            superseded = true;
            window.removeEventListener("keydown", onKey, true);
            observer?.disconnect();
            bar?.destroy();
        });
    }

    command.define(NAME, {
        doc: "Move the keyboard to the menu bar.",
        exec() {
            if (!wanted) {
                showCommandFailure(NAME, "The menu bar is off. It can be turned on in the preferences.");
                return;
            }
            // After the command prompt has closed: it gives the editor the
            // keyboard, once at once and once more a moment later
            void load().then((loaded) => setTimeout(() => loaded?.enter()));
        },
        readOnly: true
    });

    if (localStorage.getItem(LAST_SHOWN)) {
        // Hidden until the configuration says so
        void load();
    }

    register(null, { menu: api });
};
plugin.consumes = ["eventbus", "command", "config", "editor", "keys"];
plugin.provides = ["menu"];
export default plugin;
