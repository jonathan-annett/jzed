/** Keeping the browser's offer to install the editor (app/js/lib/install.ts) */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Listener = (event: unknown) => void;
let listeners: Map<string, Listener[]>;
let standalone: boolean;

/** The module, loaded anew, as a page does */
const load = () => import("../app/js/lib/install.ts");
const send = (type: string, event: object) => listeners.get(type)!.forEach((listener) => listener(event));

/** An event as the browser sends it. A real `Event` made here would not be trusted */
function offer(outcome: "accepted" | "dismissed" = "accepted", isTrusted = true) {
    return {
        isTrusted, preventDefault: vi.fn(), prompt: vi.fn(() => Promise.resolve({ outcome })),
        userChoice: Promise.resolve({ outcome })
    };
}

beforeEach(() => {
    vi.resetModules();
    listeners = new Map();
    standalone = false;
    vi.stubGlobal("window", {
        addEventListener: (type: string, listener: Listener) => listeners.set(type, [...listeners.get(type) ?? [], listener])
    });
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: standalone && query === "(display-mode: standalone)" }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it("keeps the offer, stops the browser's own banner, and says so", async () => {
    const install = await load();
    const changed = vi.fn();
    const stop = install.onInstallChange(changed);
    expect(install.canInstall()).toBe(false);
    const event = offer();
    send("beforeinstallprompt", event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(install.canInstall()).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
    // Nothing is asked before somebody wants it
    expect(event.prompt).not.toHaveBeenCalled();
    stop();
    send("beforeinstallprompt", offer());
    expect(changed).toHaveBeenCalledOnce();
});

it("uses an offer once", async () => {
    const install = await load();
    expect(await install.askToInstall()).toBe("unavailable");
    const event = offer("dismissed");
    send("beforeinstallprompt", event);
    const answers = [install.askToInstall(), install.askToInstall()];
    expect(install.canInstall()).toBe(false);
    expect(await Promise.all(answers)).toEqual(["dismissed", "unavailable"]);
    expect(event.prompt).toHaveBeenCalledOnce();
    expect(install.wasInstalled()).toBe(false);

    // The browser offers it again
    const second = offer("accepted");
    send("beforeinstallprompt", second);
    expect(await install.askToInstall()).toBe("accepted");
    expect(second.prompt).toHaveBeenCalledOnce();
    expect(event.prompt).toHaveBeenCalledOnce();
    expect(install.wasInstalled()).toBe(true);
    expect(install.canInstall()).toBe(false);
});

it("a question that the browser refuses to show is no answer", async () => {
    const install = await load();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    send("beforeinstallprompt", { ...offer(), prompt: () => Promise.reject(new Error("no user gesture")) });
    expect(await install.askToInstall()).toBe("unavailable");
    expect(install.wasInstalled()).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
});

it("an installation from the browser's menu ends the offer, and a new offer ends the installation", async () => {
    const install = await load();
    const event = offer();
    send("beforeinstallprompt", event);
    send("appinstalled", { isTrusted: true });
    expect(install.canInstall()).toBe(false);
    expect(install.wasInstalled()).toBe(true);
    expect(await install.askToInstall()).toBe("unavailable");
    expect(event.prompt).not.toHaveBeenCalled();
    send("beforeinstallprompt", offer());
    expect(install.wasInstalled()).toBe(false);
});

it("believes only events of the browser", async () => {
    const install = await load();
    const event = offer("accepted", false);
    send("beforeinstallprompt", event);
    expect(install.canInstall()).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    send("beforeinstallprompt", offer());
    send("appinstalled", { isTrusted: false });
    expect(install.canInstall()).toBe(true);
    expect(install.wasInstalled()).toBe(false);
});

it("knows the window of the installed app, also on an iPhone", async () => {
    const install = await load();
    expect(install.runsAsApp()).toBe(false);
    standalone = true;
    expect(install.runsAsApp()).toBe(true);
    standalone = false;
    vi.stubGlobal("navigator", { standalone: false });
    expect(install.runsAsApp()).toBe(false);
    vi.stubGlobal("navigator", { standalone: true });
    expect(install.runsAsApp()).toBe(true);
});
