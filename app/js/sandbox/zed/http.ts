import { showNotice } from "../../lib/notices.js";
import { ownOrigins } from "../../../deployment.ts";
import type { HttpResponse, ZedHttpModule } from "../../../types/sandbox";
import { allow, method, Refused, type HostModule } from "../api.ts";
import { mayConnect } from "../consent.ts";
import { commandRefusal, httpRule, type HttpMethod } from "../policy.ts";
import { isRestricted, type Principal } from "../principal.ts";
import { runForExtension } from "../run_command.ts";
import { anything, optional, record, text } from "../validate.ts";

/*
 * The only way for extension code to use the network. No request ever carries
 * cookies or other credentials of the browser, or says where it comes from
 * (except the Origin header, which the browser adds). Every request is logged
 * in the console, and the user allows each server for each extension
 * (`consent.ts`), except the package manager's downloads.
 */

/** Answers that only produce data. jQuery, used here before, could also run them. */
const DATA_TYPES = ["", "text", "json", "html"];
const TIMEOUT = 60_000;

const address = text(100_000);

function encodeBody(data: unknown): string {
    // As jQuery.ajax did, which extensions were written for
    return typeof data === "string" ? data :
        (globalThis as unknown as { jQuery: { param(data: unknown): string } }).jQuery.param(data);
}

async function send(caller: Principal, verb: HttpMethod, url: string, options: Record<string, unknown>): Promise<HttpResponse> {
    const dataType = optional(text(100))(options.dataType) ?? "";
    if (!DATA_TYPES.includes(dataType)) {
        throw new Refused("Unsupported data type: " + dataType);
    }
    const headers = Object.fromEntries(Object.entries(optional(record)(options.headers) ?? {})
        .map(([name, value]) => [name, String(value)]));

    const rule = httpRule(caller, verb, url, [location.origin, ...ownOrigins()]);
    if (typeof rule === "object") {
        throw new Refused(rule.refused);
    }
    const { origin, href } = new URL(url);
    if (rule === "ask" && !await mayConnect(caller, origin)) {
        throw new Refused(`The user did not allow ${caller.label} to connect to ${origin}`);
    }
    console.info(`[Network] ${caller.label}: ${verb} ${href.slice(0, 500)}`);

    const request: RequestInit = {
        method: verb,
        headers,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-cache",
        // The permission is for one server, which must not pass it on
        redirect: rule === "allow" ? "follow" : "error",
        signal: AbortSignal.timeout(TIMEOUT)
    };
    if (verb !== "GET" && options.data !== undefined && options.data !== null) {
        request.body = encodeBody(options.data);
        if (!Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) {
            request.headers = { ...headers, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" };
        }
    }
    let response: Response;
    let body: string;
    try {
        response = await fetch(href, request);
        body = await response.text();
    } catch (error) {
        console.warn("[Network] failed:", error);
        // What extensions expect for a network error
        throw 0;
    }
    if (!response.ok) {
        throw response.status;
    }
    const isJson = dataType === "json" || (dataType === "" && /\bjson\b/i.test(response.headers.get("content-type") ?? ""));
    let result: unknown = body;
    if (isJson) {
        try {
            result = JSON.parse(body);
        } catch {
            throw response.status;
        }
    }
    return [result, response.status, Object.fromEntries(response.headers)];
}

const withOptions = (verb: HttpMethod) => method([address, optional(record)],
    (caller, url, options) => send(caller, verb, url, options ?? {}));

/** Answers of `fetchUrl`, kept for the life of the page, for each extension apart */
const fetched = new Map<string, Promise<unknown>>();

export default {
    fetchUrl: method([address], (caller, url) => {
        const key = JSON.stringify([caller.id, url]);
        let answer = fetched.get(key);
        if (!answer) {
            answer = send(caller, "GET", url, { dataType: "text" }).then(([body]) => body);
            answer.catch(() => fetched.delete(key));
            fetched.set(key, answer);
        }
        return answer;
    }),
    get: method([address, anything], (caller, url, dataType) => send(caller, "GET", url, { dataType })),
    post: withOptions("POST"),
    put: withOptions("PUT"),
    del: withOptions("DELETE"),

    startServer: method([text(200), text(200)], (caller, id, handler) => {
        if (zed.getService("webserver").unsupported && !isRestricted(caller)) {
            // Shipped scripts start a server without passing the failure on, so
            // the user would not learn why nothing happens
            showNotice("command", "A web server could not be started for this extension: a web page cannot be one.");
        }
        const command = zed.getService("command");
        allow(commandRefusal(caller, handler, command.facts(handler)));
        const session = zed.getService("editor").getActiveEditor().session;
        return zed.getService("webservers").startServer(id, (request, response) => {
            const { method: verb, path, headers, query, body } = request;
            runForExtension(caller, handler, { request: { method: verb, path, headers, query, body } }, session).then((answer) => {
                const { status, headers: answered, body: content } = record(answer);
                response.status(typeof status === "number" ? status : 200);
                for (const [name, value] of Object.entries(optional(record)(answered) ?? {})) {
                    response.set(name, String(value));
                }
                response.send(typeof content === "string" ? content : "");
            }).catch((error: unknown) => {
                console.error("Something went wrong while handling a request:", error);
            });
        });
    }),
    stopServer: method([text(200)], (caller, id) => zed.getService("webservers").stopServer(id))
} satisfies HostModule<ZedHttpModule>;
