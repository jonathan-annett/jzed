/**
 * What the service worker of a served project sends to the browser. Without the
 * worker's own services, so that it can be tested on its own.
 *
 * The files of a project get no headers that restrict them, except where the
 * user chose "without network": the user is testing their own site.
 */
import type { Reason } from "../serve_protocol.ts";

/**
 * On every file of a project that is served without network. A brake and not a
 * wall: docs/static-server.md, section 4.6, lists what it stops and what
 * it does not.
 */
export const WITHOUT_NETWORK_POLICY =
    "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'self'";

/** On every answer, our own short pages included. A reload always shows the current file. */
const ALWAYS = { "Cache-Control": "no-store", "Origin-Agent-Cluster": "?1" };

/** Our own pages hold no scripts and load nothing. */
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const PAGES: Record<Reason | "method", readonly [status: number, title: string, text: string]> = {
    "not-found": [404, "Not found", "The project has no file for this address."],
    "permission": [403, "No access", "The browser no longer lets the editor read this folder. The editor can ask for access again."],
    "failed": [500, "The file could not be read", "The editor could not read the file for this address."],
    "busy": [503, "Too many requests", "The editor has too many requests waiting. Load the page again in a moment."],
    "no-editor": [503, "The editor is not connected",
        "This address shows a project that is open in jZed, in this browser. Open the project there and run “Tools:Static Server:Start”, then load this page again."],
    "method": [405, "Not possible here", "This server only gives out files: it cannot receive forms or other data."]
};

/** A short page of our own instead of a file. */
export function reasonResponse(reason: keyof typeof PAGES, method = "GET"): Response {
    const [status, title, text] = PAGES[reason];
    const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${title}</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:36em;margin:4em auto;padding:0 1em}</style>
<h1>${title}</h1>
<p>${text}</p>
`;
    return new Response(method === "HEAD" ? null : html, {
        status,
        headers: {
            ...ALWAYS,
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": PAGE_POLICY,
            ...(reason === "method" ? { Allow: "GET, HEAD" } : {})
        }
    });
}

/** Sends the browser to another path on the same host. The query is kept. */
export function movedResponse(location: string, search: string): Response {
    return new Response(null, { status: 301, headers: { ...ALWAYS, Location: location + search } });
}

/** Part of a file: the first and the last byte. */
export interface ByteRange {
    readonly start: number;
    readonly end: number;
}

/**
 * What a `Range` header asks for: one range, or `null` for the whole file (no
 * header, one that is malformed, and several ranges, which a server may
 * ignore), or "unsatisfiable".
 */
export function parseRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
    const match = /^bytes=[ \t]*(\d*)-(\d*)[ \t]*$/i.exec(header ?? "");
    if (!match || (match[1] === "" && match[2] === "")) {
        return null;
    }
    const [first, last] = [match[1]!, match[2]!];
    if (first === "") {
        // The last so many bytes
        const length = Math.min(Number(last), size);
        return length === 0 ? "unsatisfiable" : { start: size - length, end: size - 1 };
    }
    const start = Number(first);
    if (last !== "" && Number(last) < start) {
        return null;
    }
    return start >= size ? "unsatisfiable" : { start, end: last === "" ? size - 1 : Math.min(Number(last), size - 1) };
}

/** The parts of a request that decide how a file is sent. */
export interface FileRequest {
    readonly method: string;
    readonly headers: Pick<Headers, "get" | "has">;
}

/** A file of the project. */
export interface ServedFile {
    readonly status: 200 | 404;
    readonly contentType: string;
    readonly network: boolean;
    readonly file: Blob;
}

/** The answer that carries a file, or the part of it that was asked for. */
export function fileResponse({ status, contentType, network, file }: ServedFile, request: FileRequest): Response {
    const { size } = file;
    // Answers carry no version, so one that a request with If-Range names is never current
    const range = status === 200 && !request.headers.has("If-Range") ? parseRange(request.headers.get("Range"), size) : null;
    const headers: Record<string, string> = {
        ...ALWAYS,
        "Accept-Ranges": "bytes",
        ...(network ? {} : { "Content-Security-Policy": WITHOUT_NETWORK_POLICY })
    };
    if (range === "unsatisfiable") {
        return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    }
    const body = range ? file.slice(range.start, range.end + 1) : file;
    headers["Content-Type"] = contentType;
    headers["Content-Length"] = String(body.size);
    if (range) {
        headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
    }
    return new Response(request.method === "HEAD" ? null : body, { status: range ? 206 : status, headers });
}
