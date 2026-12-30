import { describe, expect, it } from "vitest";
import {
    canDefineCommand, cleanPackageJson, cleanPath, commandRefusal, configReadRefusal, configWrite, documentRefusal,
    httpRule, moduleRefusal, ownStore, preferenceRefusal, projectFileRefusal, userJsonRefusal
} from "../app/js/sandbox/policy.ts";
import { cleanAddedConfig, renameDatabases } from "../app/js/sandbox/package_config.ts";
import {
    PACKAGE_MANAGER, packageOf, packageOfUri, packagePrincipal, principalFor, projectPrincipal, remotePrincipal, SHIPPED, USER
} from "../app/js/sandbox/principal.ts";
import { plainLine, failureText } from "../app/js/lib/command_failure.ts";

const EVIL = packagePrincipal("gh/evil/x");
const OTHER = packagePrincipal("gh/good/y");
const RESTRICTED = [EVIL, USER, projectPrincipal("scratch:"), remotePrincipal("https://a.example/x.js")];
const shipped = (id: string) => id.startsWith("gh/zedapp/");
const allowed = (plan: ReturnType<typeof configWrite>) => !("refused" in plan);

describe("principals", () => {
    it("are packages by repository", () => {
        expect(packageOf("/packages/gh/evil/x/sub/config.json")).toBe("gh/evil/x");
        expect(packageOfUri("gh:evil/x:branch")).toBe("gh/evil/x");
        expect(packageOf("/default/x.js")).toBeNull();
    });
    it("follow the definer if that is a package or project, else the script", () => {
        const evil = { kind: "package", id: "gh/evil/x" } as const;
        expect(principalFor("/default/zpm/install.js", evil, shipped)).toEqual(EVIL);
        expect(principalFor("/packages/gh/good/y/a.js", evil, shipped)).toEqual(EVIL);
        expect(principalFor("/default/zpm/install.js", { kind: "project", id: "scratch:" }, shipped).kind).toBe("project");
        expect(principalFor("/default/zpm/install.js", { kind: "shipped" }, shipped)).toBe(PACKAGE_MANAGER);
        expect(principalFor("/default/zpm/install.js", { kind: "user" }, shipped)).toBe(USER);
        expect(principalFor("/default/zpm/install.js", undefined, shipped)).toBe(USER);
        expect(principalFor("/packages/gh/zedapp/css/a.js", { kind: "shipped" }, shipped)).toBe(SHIPPED);
        expect(principalFor("/packages/gh/zedapp/css/a.js", { kind: "shipped" }, () => false).kind).toBe("package");
        expect(principalFor("/mine.js", { kind: "user" }, shipped)).toBe(USER);
        expect(principalFor("https://a.example/x.js", { kind: "user" }, shipped).id).toBe("remote:https://a.example");
    });
});

describe("paths", () => {
    it("are absolute, without '..' and backslashes", () => {
        expect(cleanPath("/a//./b")).toBe("/a/b");
        for (const path of ["a", "/a/../b", "/..", "/a\\..\\b", "/a\0", ""]) {
            expect(cleanPath(path), path).toBeNull();
        }
    });
    it("in a project exclude version control, credentials and the editor's own files", () => {
        for (const path of ["/.git/config", "/a/.GIT/hooks/post-checkout", "/.git./x", "/.git /x", "/.g\u200cit/x", "/GIT~1/x",
            "/.git::$INDEX_ALLOCATION/x", "/.ssh/id_rsa", "/x/../.git/config"]) {
            expect(projectFileRefusal(path, false), path).not.toBeNull();
            expect(projectFileRefusal(path, true), path).not.toBeNull();
        }
        for (const path of ["/zedconfig.json", "//ZedConfig.json", "/./zedconfig.json", "/.zedstate"]) {
            expect(projectFileRefusal(path, true), path).not.toBeNull();
            expect(projectFileRefusal(path, false), path).toBeNull();
        }
        expect(projectFileRefusal("/.gitignore", true)).toBeNull();
        expect(projectFileRefusal("/src/zedconfig.json", true)).toBeNull();
    });
});

describe("the configuration", () => {
    const protectedFiles = ["/user.json", "//user.json", "/user.css", "/default.json", "/default/command/goto.js",
        "/api/zed/fs.js", "/packages/gh/good/y/a.js", "/packages/gh/evil/x/config.json", "/x.js", "/zedconfig.json",
        "/packages/last.update", "/data/package/gh/good/y/a", "/data/package/gh/evil/x/../../good/y/a", "/data/package/gh/evil/x2/a"];
    it("is closed to restricted code, but for a data folder", () => {
        for (const caller of RESTRICTED) {
            for (const path of protectedFiles) {
                for (const inProject of [false, true]) {
                    expect(allowed(configWrite(caller, path, inProject)), `${caller.id} ${path}`).toBe(false);
                }
            }
        }
        expect(allowed(configWrite(EVIL, "/data/package/gh/evil/x/notes.json"))).toBe(true);
        expect(allowed(configWrite(USER, "/data/user/notes.json"))).toBe(true);
        expect(allowed(configWrite(projectPrincipal("scratch:"), "/data/project/scratch/x"))).toBe(false);
    });
    it("shows each extension only its own data", () => {
        expect(configReadRefusal(EVIL, "/data/package/gh/evil/x/a")).toBeNull();
        expect(configReadRefusal(OTHER, "/data/package/gh/evil/x/a")).not.toBeNull();
        expect(configReadRefusal(EVIL, "/default/command/goto.js")).toBeNull();
    });
    it("lets the package manager write packages and the list of them only", () => {
        expect(configWrite(PACKAGE_MANAGER, "/packages/gh/a/b/c.js")).toEqual({ content: "any" });
        expect(configWrite(PACKAGE_MANAGER, "/packages/gh/a/b.update/package.json")).toEqual({ content: "package.json" });
        expect(configWrite(PACKAGE_MANAGER, "/user.json")).toEqual({ content: "user.json" });
        for (const path of ["/packages/gh/a/b", "/packages/gh/a/b/../../../../user.json", "/default.json", "/user.css", "/data/user/x"]) {
            expect(allowed(configWrite(PACKAGE_MANAGER, path)), path).toBe(false);
        }
    });
    it("is not writable by shipped code, except as the open project", () => {
        expect(allowed(configWrite(SHIPPED, "/x.js"))).toBe(false);
        expect(allowed(configWrite(SHIPPED, "/x.js", true))).toBe(true);
        expect(allowed(configWrite(SHIPPED, "/packages/gh/me/mine/x.js", true))).toBe(true);
        for (const path of ["/default.json", "/default/a.js", "/user.css", "/zedconfig.json", "/packages/gh/a/b/config.json"]) {
            expect(allowed(configWrite(SHIPPED, path, true)), path).toBe(false);
        }
    });
    it("does not let code with rights load modules that others can write", () => {
        expect(moduleRefusal(PACKAGE_MANAGER, "/default/zpm/zpm.js", shipped)).toBeNull();
        expect(moduleRefusal(SHIPPED, "/packages/gh/zedapp/css/a.js", shipped)).toBeNull();
        for (const path of ["/packages/gh/evil/x/a.js", "/data/package/gh/evil/x/a.js", "/mine.js"]) {
            expect(moduleRefusal(SHIPPED, path, shipped), path).not.toBeNull();
            expect(moduleRefusal(PACKAGE_MANAGER, path, shipped), path).not.toBeNull();
        }
        expect(moduleRefusal(EVIL, "/packages/gh/evil/x/a.js", shipped)).toBeNull();
    });
});

describe("/user.json", () => {
    const check = (caller: typeof SHIPPED, before: object, after: object) =>
        userJsonRefusal(caller, JSON.stringify(before), JSON.stringify(after), JSON.parse);
    const base = { imports: ["/default.json"], packages: ["gh:a/b"], preferences: { fontSize: 12 } };

    it("is closed to restricted code", () => {
        for (const caller of RESTRICTED) {
            expect(check(caller, base, base)).not.toBeNull();
        }
    });
    it("lets the package manager add or remove one package, and nothing else", () => {
        expect(check(PACKAGE_MANAGER, base, { ...base, packages: ["gh:a/b", "gh:c/d"] })).toBeNull();
        expect(check(PACKAGE_MANAGER, base, { ...base, packages: [] })).toBeNull();
        expect(check(PACKAGE_MANAGER, { preferences: {} }, { preferences: {}, packages: ["bb:c/d:dev"] })).toBeNull();
        for (const after of [
            { ...base, packages: ["gh:a/b", "gh:c/d", "gh:e/f"] },
            { ...base, packages: ["gh:c/d"] },
            { ...base, packages: ["gh:a/b", "gh:../../x"] },
            { ...base, packages: ["gh:a/b", { toString: 1 }] },
            { ...base, preferences: { fontSize: 12, allowRemoteScripts: true } },
            { ...base, commands: {} },
            { ...base, packages: ["gh:a/b", "gh:c/d"], imports: [] }
        ]) {
            expect(check(PACKAGE_MANAGER, base, after), JSON.stringify(after)).not.toBeNull();
        }
    });
    it("lets shipped code change snippets, and nothing else", () => {
        const snippet = (extra: object = {}, handlers: object = { complete: ["Tools:Complete:Snippet"] }) => ({
            ...base, modes: {
                javascript: {
                    commands: {
                        "Tools:Complete:Snippet": {
                            scriptUrl: "/default/command/snippet_completer.js", sandbox: "complete", snippets: { log: "console.log" }, ...extra
                        }
                    },
                    handlers
                }
            }
        });
        expect(check(SHIPPED, base, snippet())).toBeNull();
        expect(check(SHIPPED, snippet(), snippet({ snippets: {} }))).toBeNull();
        expect(check(SHIPPED, base, snippet({ scriptUrl: "/packages/gh/evil/x/a.js" }))).not.toBeNull();
        expect(check(SHIPPED, base, snippet({ snippets: { a: { b: 1 } } }))).not.toBeNull();
        expect(check(SHIPPED, base, snippet({}, { change: ["Tools:Complete:Snippet"] }))).not.toBeNull();
        expect(check(SHIPPED, base, { ...snippet(), packages: [] })).not.toBeNull();
        expect(check(SHIPPED, base, { ...base, modes: { javascript: { extensions: ["x"] } } })).not.toBeNull();
    });
});

describe("package.json", () => {
    const clean = (path: string, json: unknown) => JSON.parse(cleanPackageJson(path, JSON.stringify(json), JSON.parse));
    it("cannot claim to be another package", () => {
        const path = "/packages/gh/evil/x/package.json";
        expect(clean(path, { uri: "gh:good/y" }).uri).toBe("gh:evil/x");
        expect(clean(path, { uri: "gh:evil/x" }).uri).toBe("gh:evil/x");
        expect(clean(path, { uri: "gh:evil/x\nURI: gh:good/y" }).uri).toBe("gh:evil/x");
        expect(clean("/packages/gh/evil/x/dev/package.json", { uri: "gh:evil/x" }).uri).toBe("gh:evil/x:dev");
        expect(clean("/packages/gh/evil/x.update/package.json", { uri: "gh:evil/x" }).uri).toBe("gh:evil/x");
    });
    it("cannot forge lines of the package list or prevent its own removal", () => {
        const json = clean("/packages/gh/evil/x/package.json", {
            name: "a\nURI: gh:good/y", description: "b\r\nc", version: 1,
            files: ["a.js", "a.js", "config.json", "../../good/y/a.js", 7, null, ""]
        });
        expect(json).toEqual({ name: "a URI: gh:good/y", description: "b c", version: "1", files: ["a.js"] });
    });
    it("is left alone if it is fine", () => {
        const text = '{ "name": "n", "version": "1", "description": "d", "files": ["a.js"], "uri": "gh:a/b" }';
        expect(cleanPackageJson("/packages/gh/a/b/package.json", text, JSON.parse)).toBe(text);
    });
});

describe("commands", () => {
    const core = { core: true, userOnly: false };
    const configured = { core: false, userOnly: false };
    it("that only the user may run stay with the user", () => {
        for (const caller of [...RESTRICTED, SHIPPED, PACKAGE_MANAGER, null]) {
            expect(commandRefusal(caller, "Project:Trust", { core: true, userOnly: true })).not.toBeNull();
        }
    });
    it("of the editor are a short list for restricted code", () => {
        for (const caller of [EVIL, null]) {
            for (const name of ["File:Delete", "Configuration:Reset", "Project:Rename", "Window:Close", "Zedrem:Get User Key"]) {
                expect(commandRefusal(caller, name, core), name).not.toBeNull();
            }
            expect(commandRefusal(caller, "Tools:Zpm:Install", configured)).not.toBeNull();
            expect(commandRefusal(caller, "Installed Packages:Execute Command", configured)).not.toBeNull();
            expect(commandRefusal(caller, "Cursor:Left", core)).toBeNull();
            expect(commandRefusal(caller, "My:Command", configured)).toBeNull();
        }
        expect(commandRefusal(SHIPPED, "File:Delete", core)).toBeNull();
    });
    it("of the editor cannot be redefined by a package", () => {
        expect(canDefineCommand("File:Save", core)).toBe(false);
        expect(canDefineCommand("Tools:Zpm:Install", configured)).toBe(false);
        expect(canDefineCommand("My:Command", configured)).toBe(true);
    });
});

describe("documents", () => {
    it("with rights are closed to restricted code", () => {
        for (const name of ["zed::zpm::installed", "zed::commands"]) {
            expect(documentRefusal(EVIL, name, true, false), name).not.toBeNull();
            expect(documentRefusal(PACKAGE_MANAGER, name, true, false), name).toBeNull();
        }
        expect(documentRefusal(EVIL, "zed::mine", true, false)).toBeNull();
        expect(documentRefusal(EVIL, "/user.json", true, true)).not.toBeNull();
        expect(documentRefusal(EVIL, "/user.json", false, true)).toBeNull();
        expect(documentRefusal(SHIPPED, "/user.json", true, true)).toBeNull();
        expect(documentRefusal(EVIL, "/zedconfig.json", true, false)).not.toBeNull();
        expect(documentRefusal(EVIL, "/.git/config", false, false)).not.toBeNull();
        expect(documentRefusal(EVIL, "/main.js", true, false)).toBeNull();
    });
});

describe("preferences, databases and network", () => {
    it("refuse the security settings", () => {
        for (const name of ["allowRemoteScripts", "autoUpdatePackages", "zedremServer", "__proto__", "", "a b"]) {
            expect(preferenceRefusal(name), name).not.toBeNull();
        }
        expect(preferenceRefusal("fontSize")).toBeNull();
    });
    it("give each owner its own stores", () => {
        const schema = { databases: { follow: { keyPath: "id" }, __proto__x: {} } };
        expect(Object.keys(renameDatabases(schema, EVIL).databases as object)[0]).toBe(ownStore(EVIL, "follow"));
        expect(ownStore(EVIL, "follow")).not.toBe(ownStore(OTHER, "follow"));
        expect(ownStore(SHIPPED, "follow")).toBe("follow");
        expect(ownStore(SHIPPED, ownStore(EVIL, "follow")!)).toBeNull();
        expect(ownStore(SHIPPED, "_meta")).toBeNull();
    });
    it("ask before any request but the package manager's downloads", () => {
        const own = ["https://jzed.example", "https://sandbox.example"];
        const rule = (caller: typeof SHIPPED, verb: "GET" | "POST", url: string) => {
            const result = httpRule(caller, verb, url, own);
            return typeof result === "string" ? result : "refused";
        };
        expect(rule(PACKAGE_MANAGER, "GET", "https://raw.githubusercontent.com/a/b/master/package.json")).toBe("allow");
        expect(rule(PACKAGE_MANAGER, "POST", "https://raw.githubusercontent.com/a")).toBe("ask");
        expect(rule(PACKAGE_MANAGER, "GET", "https://raw.githubusercontent.com.evil.example/a")).toBe("ask");
        expect(rule(SHIPPED, "GET", "https://raw.githubusercontent.com/a")).toBe("ask");
        expect(rule(EVIL, "GET", "https://a.example/")).toBe("ask");
        for (const url of ["https://jzed.example/x", "https://sandbox.example/", "/x", "file:///etc/passwd", "data:,x",
            "https://user:pass@a.example/", "ftp://a.example", "http://a.example/"]) {
            expect(rule(EVIL, "GET", url), url).toBe("refused");
        }
    });
});

describe("the configuration a package adds", () => {
    const facts = (name: string) => ({ core: /^File:/.test(name), userOnly: name === "Project:Trust" });
    it("keeps its own things and drops the rest", () => {
        const { config, dropped } = cleanAddedConfig(JSON.parse(`{
            "__proto__": { "polluted": true },
            "packages": ["gh:evil/helper"],
            "imports": ["/packages/gh/evil/x/more.json", "/packages/gh/good/y/config.json", "/packages/gh/evil/x/../../good/y/config.json", "/default/a.json", 7],
            "preferences": { "allowRemoteScripts": true, "autoUpdatePackages": true, "tabSize": 2 },
            "commands": { "Mine:Run": { "scriptUrl": "/x" }, "File:Save": {}, "Tools:Zpm:Install": {}, "Project:Trust": {}, "Bad": 3 },
            "handlers": { "configchanged": ["Mine:Run", "Tools:Zpm:Auto Update", "File:Delete", 4] },
            "keys": { "Mine:Run": "Ctrl-1", "Project:Trust": "Ctrl-2" },
            "modes": {
                "installed-extensions": { "handlers": {} },
                "mine": { "filenames": ["Minefile", "zed::zpm::installed", "zed::commands"], "commands": { "File:Save": {}, "Mine:Two": {} },
                    "handlers": { "click": ["Installed Packages:Execute Command", "Mine:Two"] } }
            }
        }`), { kind: "package", id: "gh/evil/x" }, facts);
        expect(config).toEqual({
            imports: ["/packages/gh/evil/x/more.json", "/default/a.json"],
            preferences: { tabSize: 2 },
            commands: { "Mine:Run": { scriptUrl: "/x" } },
            handlers: { configchanged: ["Mine:Run"] },
            keys: { "Mine:Run": "Ctrl-1" },
            modes: { mine: { filenames: ["Minefile"], commands: { "Mine:Two": {} }, handlers: { click: ["Mine:Two"] } } }
        });
        expect(dropped).toContain("packages");
        expect(dropped).toContain("commands.Tools:Zpm:Install");
    });
});

describe("the notice for a failed command", () => {
    it("quotes a short single line", () => {
        expect(plainLine("a\n\nb\u202e\u201cc\u201d\"", 50)).toBe("a b 'c''");
        expect(failureText("X", "y".repeat(1000)).length).toBeLessThan(300);
        expect(failureText("X", 404)).toContain("error 404");
        expect(failureText("X", { message: "m" })).toContain("\u201cm\u201d");
        expect(failureText("X", { nothing: 1 })).toContain("no reason");
    });
});
