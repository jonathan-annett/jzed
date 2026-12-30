/** What the service worker of a served project sends: methods, ranges, headers. And the messages it takes. */
import { describe, expect, it } from "vitest";
import { fileResponse, movedResponse, parseRange, reasonResponse, WITHOUT_NETWORK_POLICY, type ServedFile } from "../app/serve/answers.ts";
import { MAX_PATH, parseEditorMessage, parseReady, parseReply, parseTabMessage } from "../app/serve_protocol.ts";

const file: ServedFile = { status: 200, contentType: "text/plain; charset=utf-8", network: true, file: new Blob(["0123456789"]) };

function request(headers: Record<string, string> = {}, method = "GET") {
    return { method, headers: new Headers(headers) };
}

describe("Range", () => {
    it("is read as one range, the whole file, or nothing that can be sent", () => {
        const cases: [string | null, ReturnType<typeof parseRange>][] = [
            [null, null], ["bytes=0-", { start: 0, end: 9 }], ["bytes=2-4", { start: 2, end: 4 }], ["bytes=9-9", { start: 9, end: 9 }],
            ["bytes=5-100", { start: 5, end: 9 }], ["bytes=-3", { start: 7, end: 9 }], ["bytes=-100", { start: 0, end: 9 }],
            ["Bytes= 1-2 ", { start: 1, end: 2 }],
            ["bytes=10-", "unsatisfiable"], ["bytes=10-12", "unsatisfiable"], ["bytes=-0", "unsatisfiable"],
            ["bytes=99999999999999999999-", "unsatisfiable"],
            ["bytes=4-2", null], ["bytes=0-1,4-5", null], ["bytes=-", null], ["bytes=", null], ["bytes=a-b", null], ["bytes=1", null],
            ["items=0-1", null], ["", null], ["bytes=-1-2", null], ["bytes=1.5-2", null]
        ];
        for (const [header, expected] of cases) {
            expect(parseRange(header, 10), String(header)).toEqual(expected);
        }
        expect(parseRange("bytes=0-", 0)).toBe("unsatisfiable");
        expect(parseRange("bytes=-5", 0)).toBe("unsatisfiable");
    });

    it("gives a part with 206, and 416 outside the file", async () => {
        const part = fileResponse(file, request({ Range: "bytes=2-4" }));
        expect([part.status, await part.text()]).toEqual([206, "234"]);
        expect(Object.fromEntries(part.headers)).toMatchObject({ "content-range": "bytes 2-4/10", "content-length": "3", "accept-ranges": "bytes" });
        const outside = fileResponse(file, request({ Range: "bytes=10-" }));
        expect([outside.status, outside.headers.get("Content-Range"), await outside.text()]).toEqual([416, "bytes */10", ""]);
        // There is no version that could still be the same
        expect(fileResponse(file, request({ Range: "bytes=2-4", "If-Range": '"x"' })).status).toBe(200);
        // Not of the page that says there is no file
        expect(fileResponse({ ...file, status: 404 }, request({ Range: "bytes=2-4" })).status).toBe(404);
    });
});

describe("answers", () => {
    it("carry the type, are never kept, and restrict nothing unless asked to", async () => {
        const open = fileResponse(file, request());
        expect([open.status, await open.text()]).toEqual([200, "0123456789"]);
        expect(Object.fromEntries(open.headers)).toEqual({
            "accept-ranges": "bytes", "cache-control": "no-store", "content-length": "10", "content-type": "text/plain; charset=utf-8",
            "origin-agent-cluster": "?1"
        });
        for (const [headers, status] of [[{}, 200], [{ Range: "bytes=0-1" }, 206], [{ Range: "bytes=10-" }, 416]] as const) {
            const closed = fileResponse({ ...file, network: false }, request(headers));
            expect([closed.status, closed.headers.get("Content-Security-Policy")]).toEqual([status, WITHOUT_NETWORK_POLICY]);
        }
        expect(fileResponse({ ...file, network: false, status: 404 }, request()).headers.get("Content-Security-Policy")).toBe(WITHOUT_NETWORK_POLICY);
    });

    it("to HEAD have the headers of the file and no body", async () => {
        const head = fileResponse(file, request({}, "HEAD"));
        expect([head.status, head.headers.get("Content-Length"), await head.text()]).toEqual([200, "10", ""]);
        expect(await reasonResponse("not-found", "HEAD").text()).toBe("");
    });

    it("without a file say why, on a page that can do nothing", async () => {
        const statuses = { "not-found": 404, permission: 403, failed: 500, busy: 503, "no-editor": 503, method: 405 } as const;
        for (const [reason, status] of Object.entries(statuses)) {
            const response = reasonResponse(reason as keyof typeof statuses);
            expect(response.status, reason).toBe(status);
            expect(response.headers.get("Content-Security-Policy"), reason).toContain("default-src 'none'");
            expect(response.headers.get("Cache-Control"), reason).toBe("no-store");
            expect(await response.text(), reason).toContain("<h1>");
        }
        expect(reasonResponse("method").headers.get("Allow")).toBe("GET, HEAD");
        expect(reasonResponse("no-editor").headers.has("Allow")).toBe(false);
    });

    it("that move the browser keep the query", () => {
        const moved = movedResponse("/docs/", "?a=1");
        expect([moved.status, moved.headers.get("Location"), moved.headers.get("Cache-Control")]).toEqual([301, "/docs/?a=1", "no-store"]);
    });
});

describe("messages", () => {
    it("of the server tab are a ping, a stop or a path", () => {
        expect(parseTabMessage({ type: "ping", extra: 1 })).toEqual({ type: "ping" });
        expect(parseTabMessage({ type: "stop" })).toEqual({ type: "stop" });
        expect(parseTabMessage({ type: "closing" })).toEqual({ type: "closing" });
        expect(parseTabMessage({ type: "reload", on: false })).toEqual({ type: "reload", on: false });
        for (const on of [undefined, 0, "false", null]) {
            expect(parseTabMessage({ type: "reload", on })).toBeNull();
        }
        // Of any version: the editor says so when it is another one
        expect(parseReady({ type: "jzed-serve-ready", version: 99, more: 1 })).toEqual({ type: "jzed-serve-ready", version: 99 });
        for (const data of [null, "jzed-serve-ready", {}, { type: "jzed-serve-ready" }, { type: "jzed-serve-ready", version: "1" }, { type: "ready", version: 1 }]) {
            expect(parseReady(data)).toBeNull();
        }
        expect(parseTabMessage({ type: "get", path: "/a" })).toEqual({ type: "get", path: "/a" });
        expect(parseTabMessage({ type: "get", path: "/" + "a".repeat(MAX_PATH - 1) })).not.toBeNull();
        for (const data of [null, undefined, 1, "get", [], {}, { type: "get" }, { type: "get", path: 1 }, { type: "get", path: "a" }, { type: "get", path: "" },
            { type: "get", path: ["/a"] }, { type: "get", path: "/" + "a".repeat(MAX_PATH) }, { type: "welcome" }]) {
            expect(parseTabMessage(data), JSON.stringify(data)?.slice(0, 50)).toBeNull();
        }
    });

    it("of the editor are taken only when complete", () => {
        const welcome = { type: "welcome", project: "p", network: false, reload: true };
        expect(parseEditorMessage(welcome)).toEqual(welcome);
        expect(parseEditorMessage({ type: "changed", path: "/a" })).toEqual({ type: "changed" });
        expect(parseEditorMessage({ type: "pong" })).toEqual({ type: "pong" });
        // A missing choice about the network must not pass for "allowed"
        for (const data of [null, "pong", { type: "welcome", project: "p" }, { type: "welcome", network: true }, { type: "ready" },
            { type: "welcome", project: "p", network: true }, { type: "welcome", project: "p", network: true, reload: "yes" }]) {
            expect(parseEditorMessage(data), JSON.stringify(data)).toBeNull();
        }
    });

    it("with an answer are taken only when complete, and move only within the host", () => {
        const blob = new Blob(["x"]);
        const good = { type: "file", status: 200, contentType: "text/html", network: false, file: blob };
        expect(parseReply(good)).toEqual(good);
        expect(parseReply({ type: "moved", location: "/a/" })).toEqual({ type: "moved", location: "/a/" });
        expect(parseReply({ type: "none", reason: "busy" })).toEqual({ type: "none", reason: "busy" });
        expect(parseReply({ type: "accepted" })).toEqual({ type: "accepted" });
        for (const data of [null, {}, { ...good, network: undefined }, { ...good, status: 206 }, { ...good, file: "x" }, { ...good, contentType: 1 },
            { type: "moved", location: "//evil.example/" }, { type: "moved", location: "/\\evil.example/" }, { type: "moved", location: "https://evil.example/" },
            { type: "none", reason: "method" }, { type: "none" }]) {
            expect(parseReply(data), JSON.stringify(data)).toBeNull();
        }
    });
});
