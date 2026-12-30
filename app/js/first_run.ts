/**
 * The question of the first visit: which layout. Text only, so that it costs
 * nothing to show on a slow line, and in a dialog that the configuration
 * cannot restyle (lib/modal.ts). Extension code runs on another origin: it can
 * neither open nor answer it.
 *
 * The choice is two preferences, both of which the preferences dialog shows
 * ("Menu bar" and "Always show the file tree", under Appearance). Nothing is
 * saved before the user answers. Closing the question without choosing (Escape,
 * or however else) is an answer: the Traditional layout. A page that is left
 * with the question open saves nothing, and is asked again on the next visit;
 * `showMenus` being set is what says that it was answered.
 *
 * Below the choice it says how to install the editor as an app (lib/install.ts),
 * unless this is the app. That is no part of the answer.
 */
import { button, element, openModal, type Colors } from "./lib/modal.ts";
import { askToInstall, canInstall, onInstallChange, runsAsApp, wasInstalled } from "./lib/install.ts";
import { markFirst } from "./lib/marks.ts";

interface Layout {
    readonly showMenus: boolean;
    readonly persistentTree: boolean;
}

/** The "Traditional" choice, which is also what closing the question without choosing gives. */
const TRADITIONAL: Layout = { showMenus: true, persistentTree: true };

const style = (c: Colors) => `
h2 { font-size: 18px; }
.body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
fieldset { margin: 0; padding: 0; border: 0; }
legend { padding: 0; margin: 0 0 8px; }
.choice { margin: 0 0 8px; padding: 8px 10px; border: 1px solid ${c.line}; border-radius: 6px; }
.choice.chosen { background: ${c.active}; border-color: ${c.accent}; }
label { display: flex; align-items: baseline; gap: 8px; cursor: pointer; }
input { width: auto; margin: 0; flex: none; }
.choice p { margin: 4px 0 0 22px; }
.choice .option { margin: 6px 0 0 22px; }
.install p { margin: 0 0 8px; }
.install button { margin: 0 0 6px; }
.footer { justify-content: flex-end; }
`;

/** The part about installing. `leaveFocus` is told when the button that had the focus goes. */
function installPart(leaveFocus: () => void): { readonly part: HTMLElement; readonly stop: () => void } {
    const text = element("p");
    // Announced by screen readers when it changes
    const part = element("div", { class: "install", "aria-live": "polite" });
    /** The browser's question is open. */
    let asking = false;
    const install = button("Install as an app", () => {
        if (!asking) {
            asking = true;
            void askToInstall().then((outcome) => {
                asking = false;
                // After a no the button stays: the browser makes a new offer.
                // Should it not, the next press says what is true then
                if (outcome !== "dismissed") {
                    show();
                }
            });
        }
    }, { id: "install" });

    function show(): void {
        if (asking) {
            return;
        }
        const hadFocus = (part.getRootNode() as Document | ShadowRoot).activeElement === install;
        if (wasInstalled()) {
            text.textContent = "jZed is installed as an app. The layout you choose here applies in the app and in browser tabs.";
            part.replaceChildren(text);
        } else if (runsAsApp()) {
            part.replaceChildren();
        } else if (canInstall()) {
            text.textContent = "jZed gets a window of its own, without the browser's address bar and tabs, " +
                "and more key combinations reach the editor.";
            // Not moved if it is there: that would take the focus from it
            if (!install.isConnected) {
                part.replaceChildren(install, text);
            }
        } else {
            text.textContent = "Where the browser supports it, jZed can also be installed as an app, from the browser's own menu.";
            part.replaceChildren(text);
        }
        if (hadFocus && !install.isConnected) {
            leaveFocus();
        }
    }
    show();
    return { part, stop: onInstallChange(show) };
}

export function askLayout(done: () => void): void {
    const config = zed.getService("config");
    const theme = config.getEditorTheme(String(config.getPreference("editorTheme")));
    let answer: Layout = TRADITIONAL;

    const modal = openModal({
        label: "Welcome to jZed", style, dark: theme?.dark ?? true,
        onEscape: () => modal.close(),
        onClose() {
            installing.stop();
            // The marker last: if the page goes before both are written, the
            // question is asked again
            void config.setPreference("persistentTree", answer.persistentTree);
            void config.setPreference("showMenus", answer.showMenus);
            done();
        }
    });

    const menuBar = element("input", { type: "checkbox", id: "menubar" });
    const choice = (value: string, name: string, text: string, ...more: Node[]) => {
        const radio = element("input", { type: "radio", name: "layout", value });
        const box = element("div", { class: "choice", "data-mode": value },
            element("label", {}, radio, element("strong", {}, name)), element("p", {}, text), ...more);
        return { radio, box };
    };
    const chromeless = choice("chromeless", "Chromeless",
        "Only the text. No menu bar and no file tree: files and commands are a key press away.",
        element("label", { class: "option" }, menuBar, "Enable menu bar"));
    const traditional = choice("traditional", "Traditional",
        "A menu bar along the top and the file tree on the left, as in Sublime Text or TextMate.");
    chromeless.radio.checked = true;

    function show(): void {
        for (const { radio, box } of [chromeless, traditional]) {
            box.classList.toggle("chosen", radio.checked);
        }
        // The traditional layout has one in any case
        menuBar.disabled = traditional.radio.checked;
    }

    function accept(): void {
        answer = traditional.radio.checked ? TRADITIONAL :
            { showMenus: menuBar.checked, persistentTree: false };
        modal.close();
    }
    const start = button("Start using jZed", accept, { id: "done" });

    const installing = installPart(() => start.focus());

    modal.dialog.append(
        element("h2", {}, "Welcome to jZed"),
        element("div", { class: "body" }, element("fieldset", {},
            element("legend", {}, "Pick an editor layout. It can be changed later in the preferences."),
            chromeless.box, traditional.box), installing.part),
        element("div", { class: "footer" },
            element("span", { class: "hint", id: "escape" }, "Esc closes this and gives you the Traditional layout."), start));
    modal.dialog.setAttribute("aria-describedby", "escape");
    modal.dialog.addEventListener("change", show);
    modal.dialog.addEventListener("keydown", (event) => {
        if (event.isTrusted && event.key === "Enter" && !event.repeat && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            accept();
        }
    });
    show();
    chromeless.radio.focus();
    markFirst("first-run-shown");
}
