/**
 * The preferences dialog, made from the schema. It belongs to the editor:
 * extensions cannot open it, reach into it or restyle it (`lib/modal.ts`).
 * Loaded when it is first opened.
 *
 * It shows one view at a time: the list of preferences, or, for the one that
 * was picked, a list of choices, a box to type in, or the question whether to
 * allow something risky. Switches change at once. Everything is saved through
 * the `config` service, which reads and writes `/user.json` one change at a
 * time.
 */
import { plainLine } from "../lib/command_failure.ts";
import { button, element, openModal, type Colors, type Modal } from "../lib/modal.ts";
import { holdConfiguredStyles } from "../lib/trust_ui.js";
import { listStyle, searchableList, type ListItem } from "../lib/searchable_list.ts";
import {
    GROUPS, ownPatterns, PREFERENCE_NAMES, PREFERENCES, type Preference, type PreferenceName, type ThemeKind, type ThemeNames
} from "./schema.ts";
import { notesOn, parseTyped, same, stateOf, valueText, type PreferenceState } from "./state.ts";

const style = (c: Colors) => listStyle(c) + `
.line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
.label { font-weight: bold; }
.value { margin-left: auto; min-width: 0; font-family: monospace; text-align: right; overflow-wrap: anywhere; }
#rule { overflow-wrap: anywhere; }
.about, .note { color: ${c.muted}; font-size: 12px; }
.note { font-style: italic; }
.tag { padding: 0 5px; border: 1px solid ${c.line}; border-radius: 3px; font-size: 11px; }
.security { background: ${c.warnBack}; color: ${c.warn}; border-color: ${c.warn}; font-weight: bold; }
.bad { color: ${c.bad}; border-color: ${c.bad}; font-weight: bold; }
.status { flex-basis: 100%; }
.status:empty { display: none; }
.warning { min-height: 0; overflow-y: auto; margin: 0 12px 10px; padding: 8px 10px; background: ${c.warnBack}; color: ${c.warn}; border: 1px solid ${c.warn}; border-radius: 4px; }
.warning p:last-child { margin: 0; }
`;

/** Long enough for a key press meant for something else to miss the button, as in `lib/trust_ui.js`. */
const BUTTON_DELAY = 500;

let open: Modal | null = null;

/** What the list shows when the dialog opens. */
export interface InitialView {
    /** Put into the filter box, selected, so that typing replaces it. */
    readonly filter: string;
    /** The active row. */
    readonly active: PreferenceName;
}

/** Opens the dialog, unless it is open. */
export function openPreferences(initial?: InitialView): void {
    if (!open) {
        open = createDialog(initial);
    }
}

function createDialog(initial?: InitialView): Modal {
    const config = zed.getService("config");
    const themeService = zed.getService("theme");
    const eventbus = zed.getService("eventbus");
    /** What Escape does in the current view. */
    let back: () => void = close;
    /** Undoes what the current view did outside the dialog. Runs however it is left. */
    let leave: () => void = () => {};

    function enter(onBack: () => void, onLeave: () => void = () => {}): void {
        leave();
        back = onBack;
        leave = onLeave;
        dialog.removeAttribute("role");
    }

    /** The editor theme that is shown in place of the one that is set. */
    let previewed: string | null = null;

    /** By the configuration: the page follows it a little later. */
    function isDark(): boolean {
        const theme = config.getEditorTheme(previewed ?? String(config.getPreference("editorTheme")));
        return theme?.dark ?? true;
    }

    /** Where the keyboard was: the file tree gets it back, not the editor. */
    const before = document.activeElement as HTMLElement | null;

    const modal = openModal({
        label: "Preferences", style, dark: isDark(),
        onEscape: () => back(),
        onClose() {
            leave();
            eventbus.removeListener("configchanged", onConfig);
            open = null;
            // Over the project picker, its filter field: never the editor behind it
            const phrase = document.querySelector<HTMLElement>("#phrase");
            if (phrase) {
                phrase.focus();
            } else if (before?.isConnected && before.closest("#file-tree")) {
                before.focus();
            } else {
                zed.getService("editor").getActiveEditor().focus();
            }
        }
    });
    const { dialog } = modal;
    // The key that opened it closes it (and does not reach the browser)
    dialog.addEventListener("keydown", (event) => {
        if (event.key === "," && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            close();
        }
    });

    function close(): void {
        modal.close();
    }

    function onConfig(): void {
        modal.setDark(isDark());
        refresh();
    }
    eventbus.on("configchanged", onConfig);

    /* ------------------------------------------------------- the values */

    /** Key to display name. The names can come from an installed package. */
    function themesOf(kind: ThemeKind): Record<string, string> {
        const themes = kind === "editorThemes" ? config.getEditorThemes() : config.getWindowThemes();
        return Object.fromEntries(Object.entries(themes).map(([key, theme]) => [key, plainLine(String(theme.name ?? key), 60)]));
    }

    function optionsOf(preference: Preference): Record<string, string> {
        return preference.type !== "choice" ? {} :
            typeof preference.options === "string" ? themesOf(preference.options) : preference.options;
    }

    function stateNow(name: PreferenceName): PreferenceState {
        const themes: ThemeNames = {
            editorThemes: Object.keys(config.getEditorThemes()), windowThemes: Object.keys(config.getWindowThemes())
        };
        return stateOf(PREFERENCES[name], config.getPreferenceSources(name), themes);
    }

    /** `value` undefined: reset. The editor and the list change at once; saving follows. */
    async function change(name: PreferenceName, value: unknown): Promise<void> {
        const preference: Preference = PREFERENCES[name];
        const saving = value === undefined ? config.resetPreference(name) : config.setPreference(name, value);
        zed.getService("editor").updateConfiguration();
        if (name === "editorTheme" || name === "windowTheme") {
            showTheme(name, null);
        }
        refresh();
        const words = `${preference.label}: ${valueText(preference, stateNow(name).own, optionsOf(preference))}`;
        status.textContent = words;
        if (!await saving) {
            status.textContent = `${words}. This could not be saved: /user.json was not changed.`;
        }
    }

    /* --------------------------------------------- the list of preferences */

    const status = element("div", { class: "status", role: "status" });
    const reset = button("Reset to default", () => {
        const name = active;
        if (name) {
            void change(name, undefined);
            list.input.focus();
        }
    });
    let active: PreferenceName | null = null;

    const list = searchableList({
        label: "Preferences",
        placeholder: "Filter preferences",
        onPick: (id) => pick(id as PreferenceName),
        onMove(id) {
            active = id as PreferenceName | null;
            status.textContent = "";
            showReset();
        }
    });

    function showReset(): void {
        reset.disabled = !active || !stateNow(active).stored;
    }

    /** The files of this type that have a value of their own */
    function modeNote(name: PreferenceName, show: (value: unknown) => string): string[] {
        const mode = zed.getService("editor").getActiveSession().mode;
        const value = mode?.preferences?.[name];
        return value === undefined ? [] : [`Files of the type ${plainLine(mode!.name, 60)} use another setting: ${show(value)}.`];
    }

    function itemFor(name: PreferenceName): ListItem {
        const preference: Preference = PREFERENCES[name];
        const state = stateNow(name);
        const options = optionsOf(preference);
        const show = (value: unknown) => valueText(preference, value, options);
        const tags = [
            ...(preference.risk ? [element("span", { class: "tag security" }, "Security")] : []),
            ...(state.invalid ? [element("span", { class: "tag bad" }, "Not valid")] : []),
            ...(state.changed ? [element("span", { class: "tag" }, "Changed")] : [])
        ];
        // A space between the parts, for screen readers
        return {
            id: name,
            group: preference.group,
            search: [preference.label, name, preference.description, preference.group].join(" "),
            ...(preference.type === "boolean" ? { checked: state.value === true } : {}),
            content: [
                element("div", { class: "line" }, element("span", { class: "label" }, preference.label), " ",
                    ...tags.flatMap((tag) => [tag, " "]), element("span", { class: "value" }, show(state.value))),
                " ", element("div", { class: "about" }, preference.description),
                ...[...notesOn(preference, state, config.getPreferenceSources(name).user, show), ...modeNote(name, show)]
                    .flatMap((note) => [" ", element("div", { class: "note" }, note)])
            ]
        };
    }

    // In the order of the headings
    const names = [...PREFERENCE_NAMES].sort((a, b) =>
        GROUPS.indexOf(PREFERENCES[a].group) - GROUPS.indexOf(PREFERENCES[b].group));

    function refresh(): void {
        list.setItems(names.map(itemFor));
        showReset();
    }

    function showList(): void {
        enter(close);
        dialog.replaceChildren(
            element("h2", {}, "Preferences"),
            element("div", { class: "search" }, list.input),
            list.list,
            element("div", { class: "footer" }, status,
                element("span", { class: "hint" }, "Type to filter. Up and Down move, Return or Space changes, Esc closes."),
                reset, button("Close", close))
        );
        list.setItems(names.map(itemFor), active ?? undefined);
        showReset();
        list.input.focus();
    }

    function pick(name: PreferenceName): void {
        const preference: Preference = PREFERENCES[name];
        const { own } = stateNow(name);
        switch (preference.type) {
            case "boolean":
                return request(name, own !== true);
            case "choice":
                return showChoices(name, String(own));
            default:
                return showBox(name, own);
        }
    }

    /** Changes a preference, after a question if that allows something risky. */
    function request(name: PreferenceName, value: unknown): void {
        const preference: Preference = PREFERENCES[name];
        const { own } = stateNow(name);
        if (preference.risk && value !== undefined && !same(value, own) && !same(value, preference.default)) {
            showQuestion(name, preference, preference.risk, value);
        } else {
            showListIfNeeded();
            void change(name, value);
        }
    }

    /** Shows a theme without setting it; `null`: the one that is set. */
    function showTheme(name: "editorTheme" | "windowTheme", theme: string | null): void {
        if (name === "editorTheme") {
            previewed = theme;
            modal.setDark(isDark());
            void themeService.previewEditorTheme(theme);
        } else {
            void themeService.previewWindowTheme(theme);
        }
    }

    function showListIfNeeded(): void {
        if (!list.input.isConnected) {
            showList();
        }
    }

    /* ------------------------------------------------------- one preference */

    function heading(preference: Preference): HTMLElement[] {
        return [element("h2", {}, preference.label), element("div", { class: "body" }, element("p", {}, preference.description))];
    }

    function showChoices(name: PreferenceName, current: string): void {
        const preference: Preference = PREFERENCES[name];
        const isTheme = name === "editorTheme" || name === "windowTheme";
        let shown = current;

        function show(theme: string | null): void {
            if (isTheme && (theme ?? current) !== shown) {
                shown = theme ?? current;
                showTheme(name, theme);
            }
        }
        const choices = searchableList({
            label: preference.label,
            placeholder: "Filter",
            onPick: (value) => request(name, value),
            onMove: show
        });
        enter(showList, () => show(null));
        dialog.replaceChildren(
            ...heading(preference),
            element("div", { class: "search" }, choices.input),
            choices.list,
            element("div", { class: "footer" },
                element("span", { class: "hint" }, "Up and Down " + (isTheme ? "show what it looks like" : "move") + ", Return chooses, Esc goes back."),
                button("Back", () => back()))
        );
        choices.setItems(Object.entries(optionsOf(preference)).map(([id, label]) => ({
            id, search: `${label} ${id}`, checked: id === current,
            content: [element("div", { class: "line" }, element("span", {}, label), " ",
                ...(id === current ? [element("span", { class: "tag" }, "Now")] : []))]
        })), current);
        choices.input.focus();
    }

    function showBox(name: PreferenceName, own: unknown): void {
        const preference: Preference = PREFERENCES[name];
        const isNumber = preference.type === "integer";
        const isExpression = preference.type === "text" && preference.regularExpression === true;
        const input = element("input", {
            type: "text", "aria-label": preference.label, "aria-describedby": "rule problem",
            autocomplete: "off", autocapitalize: "off", spellcheck: "false", ...(isNumber ? { inputmode: "numeric" } : {})
        });
        input.value = own === null ? "" : Array.isArray(own) ? own.join(" | ") : String(own);
        const problem = element("p", { id: "problem", class: "bad", role: "alert" });

        function save(): void {
            const result = parseTyped(preference, input.value);
            if ("problem" in result) {
                problem.textContent = result.problem;
                input.setAttribute("aria-invalid", "true");
                input.focus();
                return;
            }
            if (isExpression && (result.value === undefined || result.value === preference.default)) {
                // Not written down, so that a later, better default counts
                request(name, undefined);
            } else {
                request(name, preference.type === "patterns" ? ownPatterns(result.value as string[], preference.default) : result.value);
            }
        }
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && !event.isComposing && !event.repeat) {
                event.preventDefault();
                save();
            }
        });
        input.addEventListener("input", () => {
            problem.textContent = "";
            input.removeAttribute("aria-invalid");
        });
        enter(showList);
        const rule = preference.type === "integer" ?
            `From ${Math.max(0, preference.min)} to ${preference.max}${preference.unit ? " " + preference.unit : ""}.` +
                (preference.none ? ` Empty: ${preference.none}.` : "") :
            preference.type === "patterns" ? "Put | between them." :
            isExpression ? "Default: " + String(preference.default) : "";
        dialog.replaceChildren(
            ...heading(preference),
            element("div", { class: "body" }, input, element("p", { id: "rule", class: "about" }, rule), problem),
            element("div", { class: "footer" },
                element("span", { class: "hint" }, "Return saves, Esc goes back."),
                button("Save", save), ...(isExpression ? [button("Use the default", () => request(name, undefined), { id: "use-default" })] : []),
                button("Back", () => back()))
        );
        input.focus();
        input.select();
    }

    /* ----------------------------------------------------- the risky ones */

    function showQuestion(name: PreferenceName, preference: Preference, risk: readonly string[], value: unknown): void {
        const isSwitch = preference.type === "boolean";
        // On top of the protection of the dialog itself, as for other security questions
        enter(showList, holdConfiguredStyles());
        const yes = button(isSwitch ? "Turn on" : "Change", () => {
            showList();
            void change(name, value);
        }, { id: "confirm" });
        yes.disabled = true;
        setTimeout(() => {
            yes.disabled = false;
        }, BUTTON_DELAY);
        const no = button(isSwitch ? "Keep it off" : "Do not change", () => back(), { id: "cancel" });
        dialog.setAttribute("role", "alertdialog");
        dialog.replaceChildren(
            element("h2", {}, `${isSwitch ? "Turn on" : "Change"} \u201c${preference.label}\u201d?`),
            element("div", { class: "warning", id: "risk" }, element("p", {}, element("strong", {}, "This affects your security.")),
                ...risk.map((line) => element("p", {}, line))),
            element("div", { class: "footer" },
                element("span", { class: "hint" }, "Esc changes nothing."), no, yes)
        );
        // Never the button that allows it: a key press meant for something else must not
        no.focus();
    }

    if (initial) {
        list.input.value = initial.filter;
        active = initial.active;
    }
    showList();
    if (initial) {
        list.input.select();
    }
    return modal;
}
