/**
 * Key combinations that a web page does not get while it runs in a browser
 * tab, and which of a command's key bindings to show because of that. A menu
 * that shows a key which only closes the tab misleads.
 *
 * This decides what is *shown*. No binding is added, changed or removed: the
 * editor still listens for all of them, and in an installed window or in full
 * screen more of them arrive.
 *
 * Where the list comes from (read on 2026-12-26 from the Chromium source,
 * github.com/chromium/chromium, commit 2b463e3c506c4458eb3f01591de99dfb47dcd4a8).
 * Only the entries marked `observed` were also tried on a device; every other
 * one is assumed from that source.
 *
 * - `chrome`: `kReservedCommandIds` in `chrome/browser/ui/accelerator_table.cc`
 *   (closing, opening and restoring tabs and windows, quitting, going to the
 *   next or previous tab), with their keys from `kAcceleratorMap` there and,
 *   for the Mac, `global_keyboard_shortcuts_mac.mm` and `accelerators_cocoa.mm`.
 *   `BrowserCommandController::IsReservedCommandOrKey` reserves none of them in
 *   an app window, and only "leave full screen" and "quit" in full screen.
 * - `ash`: the ChromeOS system's own keys, `ash/public/cpp/accelerators.h`.
 *   The system takes them before the browser sees them
 *   (`ash/accelerators/accelerator_table.h`). Only those are listed that a
 *   binding could be written with without the Search key.
 * - `os`: general knowledge of the system, not from a source read here.
 *
 * Edge and other Chromium browsers may differ; other browsers were not looked
 * at.
 * Keys that are not in the list were tried as well (seen in Chrome on a Mac
 * laptop, in a tab, December 2026): see `OBSERVED_TO_ARRIVE`.
 */

/** Linux is treated as Windows: Chrome uses the same keys there. */
export type Platform = "mac" | "windows" | "chromeos";

export interface ReservedKey {
    /** Written like a binding: "Ctrl-Shift-N". */
    readonly keys: string;
    readonly platforms: readonly Platform[];
    /** What the browser or system does with it. */
    readonly does: string;
    /**
     * `high`: read in the source of who takes it (`os`: a system key that is
     * common knowledge). `medium`: read there, but it depends on settings or
     * keyboard.
     */
    readonly confidence: "high" | "medium";
    readonly source: "chrome" | "ash" | "os";
    /** Whether the page gets it in an installed app's window. Not relied on. */
    readonly appWindow: "reaches the page" | "still taken";
    /** Seen in Chrome on a Mac laptop, in a tab, December 2026: the browser took it. Absent: assumed. */
    readonly observed?: true;
}

const PC: readonly Platform[] = ["windows", "chromeos"];

function chrome(platforms: readonly Platform[], does: string, ...keys: string[]): ReservedKey[] {
    return keys.map((k) => ({
        keys: k, platforms, does, confidence: "high", source: "chrome", appWindow: "reaches the page"
    }));
}

function system(source: "ash" | "os", platforms: readonly Platform[], does: string, ...keys: string[]): ReservedKey[] {
    return keys.map((k) => ({
        keys: k, platforms, does, confidence: source === "os" ? "high" : "medium", source, appWindow: "still taken"
    }));
}

/** Taken by the browser: seen in Chrome on a Mac laptop, in a tab, December 2026. */
const OBSERVED_TAKEN: ReadonlySet<string> = new Set(["Command-N", "Command-T", "Command-W"]);

/** Keys of the editor that arrived: seen in Chrome on a Mac laptop, in a tab, December 2026. */
export const OBSERVED_TO_ARRIVE: readonly string[] =
    ["Command-0", "Command-1", "Command-2", "Command-3", "Command-P", "Command-,", "Option-T"];

const ASSUMED: readonly ReservedKey[] = [
    ...chrome(PC, "New window", "Ctrl-N"),
    ...chrome(["mac"], "New window", "Command-N"),
    ...chrome(PC, "New incognito window", "Ctrl-Shift-N"),
    ...chrome(["mac"], "New incognito window", "Command-Shift-N"),
    ...chrome(PC, "New tab", "Ctrl-T"),
    ...chrome(["mac"], "New tab", "Command-T"),
    ...chrome(PC, "Reopen a closed tab", "Ctrl-Shift-T"),
    ...chrome(["mac"], "Reopen a closed tab", "Command-Shift-T"),
    ...chrome(PC, "Close the tab", "Ctrl-W", "Ctrl-F4"),
    ...chrome(["mac"], "Close the tab", "Command-W"),
    ...chrome(PC, "Close the window", "Ctrl-Shift-W"),
    // On Linux the window manager does this, not Chrome
    ...chrome(PC, "Close the window", "Alt-F4"),
    ...chrome(["mac"], "Close the window", "Command-Shift-W"),
    ...chrome(["mac"], "Quit", "Command-Q"),
    ...chrome(["mac", ...PC], "Next or previous tab",
        "Ctrl-Tab", "Ctrl-Shift-Tab", "Ctrl-PageUp", "Ctrl-PageDown"),
    ...chrome(["mac"], "Next or previous tab",
        "Command-Shift-[", "Command-Shift-]", "Command-Option-Left", "Command-Option-Right"),

    ...system("os", ["mac"], "Switch application, search", "Command-Tab", "Command-Shift-Tab", "Command-Space"),
    ...system("os", ["windows"], "Switch window, task manager", "Alt-Tab", "Alt-Shift-Tab", "Ctrl-Shift-Esc"),

    ...system("ash", ["chromeos"], "Switch window", "Alt-Tab", "Alt-Shift-Tab"),
    ...system("ash", ["chromeos"], "Sign out", "Ctrl-Shift-Q"),
    ...system("ash", ["chromeos"], "Terminal (crosh), spoken feedback", "Ctrl-Alt-T", "Ctrl-Alt-Z"),
    ...system("ash", ["chromeos"], "Switch keyboard input method", "Ctrl-Space", "Ctrl-Shift-Space"),
    ...system("ash", ["chromeos"], "Snap, minimise or maximise the window", "Alt-[", "Alt-]", "Alt--", "Alt-="),
    ...system("ash", ["chromeos"], "Open an app of the shelf",
        "Alt-1", "Alt-2", "Alt-3", "Alt-4", "Alt-5", "Alt-6", "Alt-7", "Alt-8", "Alt-9"),
    ...system("ash", ["chromeos"], "Shelf, status area, notifications, files and other system panels",
        "Alt-Shift-L", "Alt-Shift-S", "Alt-Shift-N", "Alt-Shift-P", "Alt-Shift-M", "Alt-Shift-V", "Alt-Shift-I")
];

export const RESERVED: readonly ReservedKey[] = ASSUMED.map((entry) =>
    OBSERVED_TAKEN.has(entry.keys) ? { ...entry, observed: true } : entry);

const MODIFIERS: Readonly<Record<string, string>> = {
    ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", shift: "shift",
    command: "meta", cmd: "meta", meta: "meta", super: "meta"
};
const KEY_NAMES: Readonly<Record<string, string>> = { pgup: "pageup", pgdown: "pagedown", escape: "esc", return: "enter" };

/**
 * One form for all the ways a binding is written ("Command+Ctrl+F",
 * "Ctrl-+", "Command--"): the modifiers in a fixed order, then the key.
 */
export function normalizeCombo(combo: string): string {
    let rest = combo.trim();
    const modifiers = new Set<string>();
    for (;;) {
        // A separator with something after it: "-" or "+" alone is the key
        const match = /^([a-z]+)[-+](?=.)/i.exec(rest);
        const modifier = match && MODIFIERS[match[1]!.toLowerCase()];
        if (!modifier) {
            break;
        }
        modifiers.add(modifier);
        rest = rest.slice(match![0].length);
    }
    const key = rest.toLowerCase();
    return [...["ctrl", "alt", "shift", "meta"].filter((m) => modifiers.has(m)), KEY_NAMES[key] ?? key].join(" ");
}

const byPlatform = new Map<Platform, ReadonlySet<string>>();

/** Whether a browser tab (or the system) keeps this combination from the page. */
export function isReserved(combo: string, platform: Platform): boolean {
    let set = byPlatform.get(platform);
    if (!set) {
        set = new Set(RESERVED.filter((entry) => entry.platforms.includes(platform))
            .map((entry) => normalizeCombo(entry.keys)));
        byPlatform.set(platform, set);
    }
    return set.has(normalizeCombo(combo));
}

/** A binding as `keys.json` writes it: one for all platforms, or one for Macs and one for the rest. */
export type Binding = string | { readonly mac?: string; readonly win?: string };

/** Every combination of a binding on a platform: "A|B" is two. */
export function alternatives(binding: Binding | undefined, platform: Platform): string[] {
    const text = typeof binding === "string" ? binding : platform === "mac" ? binding?.mac : binding?.win;
    // "Ctrl-|" would be one key
    return text ? text.split(/(?<![-+])\|/) : [];
}

/** The first of the combinations that reaches the page; `undefined` if none does. */
export function shownBinding(binding: Binding | undefined, platform: Platform): string | undefined {
    return alternatives(binding, platform).find((combo) => !isReserved(combo, platform));
}

export function platformOf(navigator: { readonly platform: string; readonly userAgent: string }): Platform {
    if (/\bCrOS\b/.test(navigator.userAgent)) {
        return "chromeos";
    }
    return /mac/i.test(navigator.platform) ? "mac" : "windows";
}

/** Is this the window of an installed app, where the browser reserves less? */
export function isInstalledWindow(): boolean {
    return typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches;
}
