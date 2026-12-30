import { describe, expect, it } from "vitest";
import {
    DEPLOYMENTS, editorOriginFor, editorOriginForServed, newServeLabel, relayFor, relaySource, roleOf, sandboxOriginFor, serveOriginOf, type Deployment
} from "../app/deployment.ts";
import { route } from "../app/routing.ts";
import { CHECK_WORKER_FILES } from "../app/ace_files.ts";
import { CHECK_WORKER_POLICY, editorPolicy, framePolicy, previewPolicy } from "../app/security_headers.ts";
import { editorHeadersFile, sandboxHeadersFile, serveHeadersFile } from "../scripts/static_sites.ts";
import { FRAME_PAGE, PREVIEW_PAGE, WORKER_SCRIPTS } from "../app/sandbox_files.ts";
import { CONTROL_PAGE, SERVE_FILES, SERVE_WORKER } from "../app/serve_files.ts";

const EDITOR = "https://jzed.dev";
const SANDBOX = "https://sandbox.jzed.net";

describe("deployment", () => {
    it("pairs editor and sandbox, and fails closed", () => {
        expect(sandboxOriginFor(EDITOR)).toBe(SANDBOX);
        expect(editorOriginFor(SANDBOX)).toBe(EDITOR);
        expect(sandboxOriginFor("http://localhost:5173")).toBe("http://sandbox.localhost:5173");
        for (const origin of [SANDBOX, "https://jzed.workers.dev", "http://127.0.0.1:5173", "https://localhost", "http://jzed.dev",
            "https://jzed.dev:8443", "http://evil.localhost:5173", "null", ""]) {
            expect(sandboxOriginFor(origin), origin).toBeNull();
        }
        expect(roleOf("https://a.example", [{ editor: "https://a.example", sandbox: "https://a.example" }])).toBeNull();
    });
});

describe("host names of served projects", () => {
    const LABEL = "abcdefghijklmnopqrstuvwx27";
    const flat = DEPLOYMENTS[0]!;
    const dotted: Deployment = { editor: "https://name.com", sandbox: "https://sandbox.name.io", serveSuffix: ".name.io" };

    /** Origins with `host` in place of the label and suffix that must have no role */
    function strangers(suffix: string): string[] {
        const labels = [LABEL.slice(1), LABEL + "a", LABEL.toUpperCase(), LABEL.slice(1) + "1", LABEL.slice(1) + "-", "", "www",
            "livecheck1", "x." + LABEL, LABEL + ".x", LABEL.slice(1) + "."];
        return [...labels.map((label) => `https://${label}${suffix}`), `http://${LABEL}${suffix}`, `https://${LABEL}${suffix}:8443`,
            `https://${LABEL}${suffix}/`, `https://${LABEL}${suffix}.evil.example`, `https://${LABEL}x${suffix.slice(1)}`,
            `https://user@${LABEL}${suffix}`];
    }

    it("are a label and the suffix, flat or with a dot", () => {
        expect(flat.serveSuffix).toBe("-static.jzed.net");
        for (const [deployment, origin] of [[flat, `https://${LABEL}-static.jzed.net`], [dotted, `https://${LABEL}.name.io`]] as const) {
            expect(serveOriginOf(deployment, LABEL)).toBe(origin);
            expect(roleOf(origin, [deployment])).toEqual({ kind: "serve", deployment });
            expect(editorOriginForServed(origin, [deployment])).toBe(deployment.editor);
            // Neither an editor nor a sandbox
            expect(sandboxOriginFor(origin, [deployment])).toBeNull();
            expect(editorOriginFor(origin, [deployment])).toBeNull();
            for (const other of strangers(deployment.serveSuffix!)) {
                expect(roleOf(other, [deployment]), other).toBeNull();
            }
            for (const label of ["", "a", LABEL + "a", "a.b", LABEL.toUpperCase()]) {
                expect(serveOriginOf(deployment, label), label).toBeNull();
            }
        }
        expect(roleOf("https://sandbox.name.io", [dotted])?.kind).toBe("sandbox");
        expect(roleOf(`https://${LABEL}.static.jzed.net`)).toBeNull();
        expect(roleOf(`https://${LABEL}.jzed.net`)).toBeNull();
    });

    it("exist only where a proper suffix is configured", () => {
        for (const serveSuffix of [undefined, "", "name.io", "-static", ".name.io/", ".na me.io", "..io", ".name.io:x", "@name.io", ".Name.io"]) {
            const deployment = { ...dotted, serveSuffix } as Deployment;
            expect(serveOriginOf(deployment, LABEL), serveSuffix).toBeNull();
            expect(roleOf(`https://${LABEL}${serveSuffix ?? ""}`, [deployment]), serveSuffix).toBeNull();
        }
    });

    it("work for development on any port", () => {
        expect(roleOf(`http://${LABEL}-static.localhost:5173`)).toMatchObject({ kind: "serve", deployment: { editor: "http://localhost:5173" } });
        expect(editorOriginForServed(`http://${LABEL}-static.localhost`)).toBe("http://localhost");
        for (const origin of [`https://${LABEL}-static.localhost:5173`, `http://x-static.localhost:5173`, `http://x.${LABEL}-static.localhost:5173`,
            `http://${LABEL}.static.localhost:5173`, `http://${LABEL}.localhost:5173`, "http://-static.localhost:5173"]) {
            expect(roleOf(origin), origin).toBeNull();
        }
    });

    it("start with 26 random characters", () => {
        const labels = Array.from({ length: 200 }, newServeLabel);
        expect(new Set(labels).size).toBe(200);
        labels.forEach((label) => expect(label).toMatch(/^[a-z2-7]{26}$/));
        // Every character of the alphabet turns up in 5,200 of them
        expect(new Set(labels.join("")).size).toBe(32);
    });

    it("answer with the files of the serving site, and the page for a missing one", () => {
        const site = `https://${LABEL}-static.jzed.net`;
        for (const file of SERVE_FILES) {
            expect(route(site + file, "GET"), file).toMatchObject({ kind: "serve", path: file, status: 200 });
        }
        for (const path of ["/", "/index.html", "/secret/plan.txt", "/editor.html", "/sandbox/frame.html", "/__jzed__/", "/__JZED__/control.html",
            "/__jzed__/control", "/__jzed__/worker.ts", "/serve/control.html", "/_headers"]) {
            const decision = route(site + path, "GET");
            expect(decision, path).toMatchObject({ kind: "serve", path: "/404.html", status: 404 });
            expect(decision.headers["Content-Security-Policy"], path).toContain("default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'");
            expect(decision.headers, path).not.toHaveProperty("Service-Worker-Allowed");
        }
        expect(route(site + "/", "POST")).toMatchObject({ kind: "refuse", status: 405 });
        expect(route(site + SERVE_WORKER, "GET").headers["Service-Worker-Allowed"]).toBe("/");
        const control = route(site + CONTROL_PAGE, "GET").headers;
        expect(control["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
        // It would cut the server tab off from the editor
        expect(control).not.toHaveProperty("Cross-Origin-Opener-Policy");
        expect(control).not.toHaveProperty("Service-Worker-Allowed");
        // And nothing of it on the other two hosts
        for (const file of SERVE_FILES) {
            expect(route(SANDBOX + file, "GET"), file).toMatchObject({ kind: "refuse", status: 404 });
        }
        for (const path of ["/serve/control.html", "/serve", "/%73erve/worker.js", "/SERVE/404.html"]) {
            expect(route(EDITOR + path, "GET"), path).toMatchObject({ kind: "refuse", status: 404 });
        }
    });
});

describe("routing", () => {
    it("serves the editor on its host, without the sandbox pages", () => {
        expect(route(EDITOR + "/editor?url=scratch%3A", "GET")).toMatchObject({ kind: "asset", path: "/editor" });
        for (const path of [FRAME_PAGE, PREVIEW_PAGE, "/sandbox", "/sandbox/frame", "/%73andbox/frame", "//sandbox/frame", "/SANDBOX/frame.html", "/%"]) {
            expect(route(EDITOR + path, "GET"), path).toMatchObject({ kind: "refuse", status: 404 });
        }
        expect(route(EDITOR + "/", "POST")).toMatchObject({ kind: "refuse", status: 405 });
    });
    it("serves only the listed files on the sandbox host", () => {
        for (const path of [FRAME_PAGE, PREVIEW_PAGE, ...WORKER_SCRIPTS]) {
            expect(route(SANDBOX + path, "GET").kind, path).toBe("asset");
        }
        expect(route(SANDBOX + "/", "GET")).toMatchObject({ kind: "redirect", location: EDITOR + "/" });
        for (const path of ["/editor", "/editor.html", "/index.html", "/js/boot.js", "/config/default.json", "/sandbox/", "/ace/ace.js", "/version.json"]) {
            expect(route(SANDBOX + path, "GET"), path).toMatchObject({ kind: "refuse", status: 404 });
        }
    });
    it("sends every other host name to the editor", () => {
        expect(route("https://jzed.someone.workers.dev/editor?url=x", "GET")).toMatchObject({ kind: "redirect", location: EDITOR + "/editor?url=x" });
        expect(route("http://sandbox.jzed.net/sandbox/frame.html", "GET")).toMatchObject({ kind: "redirect", location: SANDBOX + "/sandbox/frame.html" });
        expect(route("https://x.example//evil.example/", "GET")).toMatchObject({ location: EDITOR + "//evil.example/" });
    });
    it("gives the frames no network, and only the editor as parent", () => {
        for (const page of [FRAME_PAGE, PREVIEW_PAGE]) {
            const policy = route(SANDBOX + page, "GET").headers["Content-Security-Policy"]!;
            expect(policy).toContain("default-src 'none'");
            expect(policy).toContain("connect-src 'none'");
            expect(policy).toContain("frame-ancestors " + EDITOR);
            expect(policy).not.toContain("'self'");
        }
        expect(route(SANDBOX + PREVIEW_PAGE, "GET").headers["Content-Security-Policy"]).not.toContain("unsafe-eval");
        const editor = route(EDITOR + "/", "GET").headers["Content-Security-Policy"]!;
        expect(editor).toContain("frame-ancestors 'none'");
        expect(editor).toContain("script-src 'self';");
        expect(editor).toContain("frame-src " + SANDBOX + ";");
    });
});


describe("the relay for shared sessions", () => {
    const shipped = DEPLOYMENTS[0]!;
    const without: Deployment = { editor: shipped.editor, sandbox: shipped.sandbox, serveSuffix: shipped.serveSuffix! };
    const sources = (deployment: Deployment) =>
        /(?:^|; )connect-src ([^;]*)/.exec(editorPolicy(deployment))![1]!.split(" ");

    it("is the only WebSocket address in the editor's production policy", () => {
        expect(sources(shipped)).toEqual(["'self'", "https:", "wss://aceedit.net"]);
        for (const file of ["/", "/editor.html", ...CHECK_WORKER_FILES]) {
            const { headers } = route(EDITOR + file, "GET");
            expect(headers["Content-Security-Policy"]!.match(/\bwss?:\S*/g), file).toEqual(["wss://aceedit.net;"]);
            expect(headers["Content-Security-Policy"]).not.toContain("localhost");
        }
        for (const text of [editorHeadersFile(shipped), sandboxHeadersFile(shipped), serveHeadersFile()]) {
            expect(text).not.toMatch(/localhost|ws:|wss:(?!\/\/aceedit\.net;)|wss:.*wss:/);
        }
    });

    it("changes nothing else in the editor's policy, and nothing at all in the others", () => {
        expect(editorPolicy(shipped).replace(" wss://aceedit.net", "")).toBe(editorPolicy(without));
        expect(framePolicy(shipped)).toBe(framePolicy(without));
        expect(framePolicy(shipped)).toContain("; connect-src 'none'; ");
        expect(previewPolicy(shipped)).toBe(previewPolicy(without));
        expect(previewPolicy(shipped)).toContain("; connect-src 'none'; ");
        expect(CHECK_WORKER_POLICY).toBe("default-src 'none'; script-src 'self'; worker-src 'none'");
        for (const address of [SANDBOX + FRAME_PAGE, SANDBOX + PREVIEW_PAGE, `https://${"a".repeat(26)}-static.jzed.net/`]) {
            expect(JSON.stringify(route(address, "GET").headers), address).not.toMatch(/wss?:/);
        }
    });

    it("is one value for the policy and for the library, and a local one only for a local editor", () => {
        expect(relayFor(EDITOR)).toBe("https://aceedit.net");
        expect(sources(shipped)).toContain(relaySource(relayFor(EDITOR)!));
        for (const origin of ["http://localhost:5173", "http://localhost:4174"]) {
            expect(relayFor(origin)).toBe("http://localhost:8787");
            expect(sources(roleOf(origin)!.deployment)).toEqual(["'self'", "https:", "ws://localhost:8787"]);
        }
        for (const origin of [SANDBOX, "https://localhost", "https://jzed.workers.dev", "http://127.0.0.1:5173", "http://sandbox.localhost:5173"]) {
            expect(relayFor(origin), origin).toBeNull();
        }
        expect(relayFor("https://a.example", [{ editor: "https://a.example", sandbox: "https://b.example" }])).toBeNull();
    });

    it("must be a whole origin", () => {
        expect(relaySource("https://relay.example:8443")).toBe("wss://relay.example:8443");
        for (const relay of ["", "https:", "wss:", "https://", "https://*", "https://*.example", "https://a.example/", "https://a.example b.example",
            "http://a.example", "wss://a.example", "https://a.example; script-src *", "https://localhost"]) {
            expect(() => editorPolicy({ ...without, relay }), relay).toThrow("Not the origin of a relay");
        }
    });
});
