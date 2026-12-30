/** What decides whether a shared session may be a project at all, and how far it is trusted */
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { beforeEach, expect, it, vi } from "vitest";

const values = new Map<string, string>();
// A classic script of the page
runInThisContext(readFileSync(new URL("../app/dep/json5.js", import.meta.url), "utf8"));
Object.assign(globalThis, {
    location: { search: "", origin: "http://localhost" },
    localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key)
    }
});
const loaded = vi.fn();
vi.mock("../app/js/fs/session_project.ts", () => {
    loaded();
    return { pair: async () => "paired", forget: async () => {}, openSessionProject: async () => ({ fs: "the files", title: "theirs" }) };
});
const showGate = vi.fn();
vi.mock("../app/js/fs/local_gate.ts", () => ({ showGate }));

const { projectDatabaseName, projectMarker, sessionProjectGone, sessionProjectId, sessionsTurnedOn } = await import("../app/js/fs/session_address.ts");
const { canBeTrusted, isProjectTrusted, setProjectTrusted } = await import("../app/js/lib/project_trust.js");
const { isServable } = await import("../app/js/serve/target.ts");
const { default: fsPicker } = await import("../app/js/fs_picker.js");
const { default: projects } = await import("../app/js/session_projects.ts");
const { default: sessionPlugin } = await import("../app/js/fs/session_plugin.ts");
const { instantiate } = await import("./plugin.ts");

const configfs = (text: string | null) => ({ readFile: async () => text ?? Promise.reject(404) });
const ON = '{ preferences: { joinSessions: true } }';
const history = () => ({ pushProject: vi.fn(), removeProject: vi.fn(async () => {}) });
const ADDRESS = "aceedit:0f0e-1";

beforeEach(() => {
    values.clear();
    vi.clearAllMocks();
});

it("an address is the scheme and a local id, nothing else", async () => {
    expect(sessionProjectId(ADDRESS)).toBe("0f0e-1");
    // The last one has a character that only a session id would
    for (const url of ["aceedit:", "aceedit:a/b", "aceedit:a#b", "aceedit:a?b", "aceedit:a b", "aceedit://a", " aceedit:a", "local:a", "https://aceedit.net/pair/x#y",
        "aceedit:" + "a".repeat(65), "aceedit:abc_def"]) {
        expect(sessionProjectId(url), url).toBeNull();
        if (url !== "local:a") {
            await expect(fsPicker(url), url).rejects.toThrow("Not supported");
        }
    }
    expect(await fsPicker(ADDRESS)).toMatchObject({ packagePath: "./fs/session", url: ADDRESS });
});

it("sessions are on only if the user's own file says exactly true", async () => {
    expect(await sessionsTurnedOn(configfs(ON))).toBe(true);
    for (const text of [null, "", "{", "null", "{}", '{"preferences": null}', '{"preferences": {"joinSessions": false}}',
        '{"preferences": {"joinSessions": "true"}}', '{"preferences": {"joinSessions": 1}}', '{"joinSessions": true}']) {
        expect(await sessionsTurnedOn(configfs(text)), String(text)).toBe(false);
    }
});

it("while they are off, the service refuses and loads nothing", async () => {
    const off = await instantiate(projects, "session_projects", {}, { configfs: configfs("{}"), history: history() });
    await expect(off.pair("https://aceedit.net/pair/SECRET#SECRET")).rejects.toThrow(/^Shared sessions are turned off \(preference joinSessions\)$/);
    await expect(off.forget(ADDRESS)).rejects.toThrow("turned off");
    const register = vi.fn();
    const recent = history();
    sessionPlugin({ packagePath: "", url: ADDRESS }, { configfs: configfs("{}"), history: recent } as any, register);
    await vi.waitFor(() => expect(showGate).toHaveBeenCalledOnce());
    expect(showGate.mock.calls[0]![0]).toContain("turned off");
    expect([register, recent.pushProject, recent.removeProject, loaded].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0, 0]);
});

it("while they are on, a project is opened and kept among the recent ones", async () => {
    const recent = history();
    expect(await instantiate(sessionPlugin, "fs", { url: ADDRESS }, { configfs: configfs(ON), history: recent })).toBe("the files");
    expect(recent.pushProject).toHaveBeenCalledWith("theirs", ADDRESS);
    const service = await instantiate(projects, "session_projects", {}, { configfs: configfs(ON), history: recent });
    expect(await service.pair("link")).toBe("paired");
    await expect(service.forget("local:abc")).rejects.toThrow("Not a shared session");
    await service.forget(ADDRESS);
    expect(recent.removeProject).toHaveBeenCalledWith(ADDRESS);
});

it("a session is never trusted, whatever is stored, and cannot be served", () => {
    expect(canBeTrusted(ADDRESS)).toBe(false);
    setProjectTrusted(ADDRESS, true);
    expect(values.get("zedTrustedProjects") ?? "").not.toContain("aceedit");
    values.set("zedTrustedProjects", JSON.stringify({ [ADDRESS]: true, "local:a": true }));
    expect(isProjectTrusted(ADDRESS)).toBe(false);
    expect(isProjectTrusted("local:a")).toBe(true);
    expect(canBeTrusted("local:a")).toBe(true);
    expect(isServable(ADDRESS)).toBe(false);
});

it("a project counts as deleted when its marker is gone, and only a session project does", () => {
    values.set(projectMarker("0f0e-1"), "1");
    expect(sessionProjectGone(ADDRESS)).toBe(false);
    values.clear();
    expect(sessionProjectGone(ADDRESS)).toBe(true);
    expect(sessionProjectGone("local:a")).toBe(false);
    expect(projectDatabaseName(ADDRESS)).toBe("aceedit_0f0e_1");
});
