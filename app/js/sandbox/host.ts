/**
 * The `sandbox` service: runs command scripts in workers on the sandbox origin
 * and answers their `zed/*` calls.
 *
 * THIS IS THE SECURITY BOUNDARY. Everything that arrives on a worker's port may
 * have been written by hostile code. What holds here:
 * - each sandbox has its own port, its own numbering and its own table of
 *   pending commands, so it can answer only what it was asked;
 * - the caller of a request is the sandbox's principal, decided before the
 *   worker was started and never read from a message;
 * - only the methods in `zed/` can be called, by exact name, and each checks its
 *   arguments and applies the policy (`policy.ts`).
 */
/// <reference types="vite/client" />
import { showNotice, clearNotice } from "../lib/notices.js";
import { scriptLocation } from "../lib/urls.js";
import type { CommandInfo, HostToWorkerCommand, HostToWorkerReply } from "../../types/sandbox";
import type { ZedSession } from "../../types/ace";
import type { CommandSpec, InputableName } from "../../types/config";
import { prepareFrame, removeFrame, startWorker, SandboxUnavailable, type WorkerHandle } from "./frame_link.ts";
import type { ApiMethod } from "./api.ts";
import type { Principal } from "./principal.ts";
import { markFirst } from "../lib/marks.ts";
import { debug } from "../lib/debug_log.ts";

/** The host side of the `zed/*` API, by file path. */
const hostModules = import.meta.glob<Record<string, ApiMethod>>("./zed/*.ts", { eager: true, import: "default" });

const LOG_LEVELS = ["log", "warn", "error", "info"] as const;
const NOTICE = "sandbox";

interface Pending {
    resolve(result: unknown): void;
    reject(error: unknown): void;
}

/** Looks up a method. The names come from extension code: no inherited members, no other modules. */
function findMethod(module: unknown, call: unknown): ApiMethod | string {
    const file = typeof module === "string" && /^zed\/[a-z_]+$/.test(module) ? `./${module}.ts` : "";
    if (!Object.hasOwn(hostModules, file)) {
        return "No such module: " + (typeof module === "string" ? module.slice(0, 200) : typeof module);
    }
    const methods = hostModules[file]!;
    return typeof call === "string" && Object.hasOwn(methods, call) ? methods[call]! : "No such method: " + (typeof call === "string" ? call.slice(0, 200) : typeof call);
}

/** What the extension is told: numbers (such as 404) and strings as they are, errors by their message. */
function describe(error: unknown): unknown {
    if (error instanceof Error) {
        return error.message;
    }
    return error === undefined || error === null ? "failed" : error;
}

/**
 * The script of a command: a normal path in the configuration, or an http(s)
 * URL if the user allows remote scripts. Throws for anything else.
 */
export function scriptOf(spec: CommandSpec): string {
    const allowRemote = zed.getService("config").getUserPreference("allowRemoteScripts") === true;
    return String(scriptLocation(spec.scriptUrl, allowRemote)).replace(/^configfs!/, "");
}

/** One worker with extension code, acting for one principal. */
export class Sandbox {
    readonly principal: Principal;
    private readonly name: string;
    private worker: Promise<WorkerHandle> | null = null;
    private stopWorker: (() => void) | null = null;
    private readonly pending = new Map<number, Pending>();
    private lastId = 0;

    constructor(principal: Principal, name: string) {
        this.principal = principal;
        this.name = name;
    }

    /** Whether a command is still running. */
    get busy(): boolean {
        return this.pending.size > 0;
    }

    /**
     * Runs a command script. `info` holds extra arguments, which can come from
     * extension code: they do not choose the script, the sandbox or the inputs.
     */
    async execCommand(spec: CommandSpec, session: ZedSession, info?: object | null): Promise<unknown> {
        // Throws, rejecting this command, for a script that is not allowed
        const url = "configfs!" + scriptOf(spec);
        const { scriptUrl: _script, sandbox: _sandbox, inputs: _inputs, ...extra } = (info ?? {}) as Partial<CommandSpec>;
        const inputs: Record<string, unknown> = {};
        for (const name of Object.keys(spec.inputs ?? {})) {
            inputs[name] = zed.getService("sandboxes").getInputable(session, name as InputableName);
        }
        const data = { ...spec, ...extra, path: session.filename, inputs } as CommandInfo;
        const id = ++this.lastId;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.getWorker().then(({ port }) => {
                const command: HostToWorkerCommand = { id, url, data };
                port.postMessage(command);
            }).catch((error: unknown) => {
                this.pending.delete(id);
                reject(error);
            });
        });
    }

    /** Ends the worker. Commands that are running fail. The next command starts a new one. */
    destroy(reason = "The sandbox was reset"): void {
        this.stopWorker?.();
        this.stopWorker = null;
        this.worker = null;
        for (const { reject } of this.pending.values()) {
            reject(new Error(reason));
        }
        this.pending.clear();
    }

    private getWorker(): Promise<WorkerHandle> {
        this.worker ??= this.start();
        return this.worker;
    }

    private async start(): Promise<WorkerHandle> {
        let ready = false;
        let ended = false;
        this.stopWorker = () => {
            ended = true;
        };
        try {
            const handle = await startWorker(this.name, (message) => {
                if (!ready && !ended) {
                    this.destroy("Extension code could not be started: " + message);
                }
            });
            if (ended) {
                handle.stop();
                throw new Error("The sandbox was reset");
            }
            this.stopWorker = () => {
                ended = true;
                handle.stop();
            };
            handle.port.onmessage = (event: MessageEvent<unknown>) => {
                ready = true;
                markFirst("sandbox-worker");
                if (!ended) {
                    this.receive(handle.port, event.data);
                }
            };
            clearNotice(NOTICE);
            return handle;
        } catch (error) {
            if (!ended) {
                this.worker = null;
                if (error instanceof SandboxUnavailable) {
                    showNotice(NOTICE, `Extensions do not run: ${error.message}. You can still edit files, ` +
                        "but commands, checks and completions that come from extensions do nothing.");
                }
            }
            throw error;
        }
    }

    /** A message from the worker. Assume nothing about it. */
    private receive(port: MessagePort, message: unknown): void {
        if (typeof message !== "object" || message === null) {
            return;
        }
        const data = message as Record<string, unknown>;
        if (data.type === "request") {
            void this.answer(port, data);
        } else if (data.type === "log") {
            const level = LOG_LEVELS.find((known) => known === data.level) ?? "log";
            const text = typeof data.message === "string" ? data.message.slice(0, 10_000) : "";
            // What Zed's own extensions say in passing is routine; what the
            // user's scripts and installed packages say is shown
            const ours = this.principal.kind === "shipped" || this.principal.kind === "packages";
            if (ours && (level === "log" || level === "info")) {
                debug("[Sandbox]", text);
            } else {
                console[level]("[Sandbox]", text);
            }
        } else if (typeof data.replyTo === "number") {
            const pending = this.pending.get(data.replyTo);
            if (!pending) {
                console.warn("The sandbox answered a command that is not running:", data.replyTo);
                return;
            }
            this.pending.delete(data.replyTo);
            markFirst("first-result");
            if (data.err) {
                pending.reject(data.err);
            } else {
                pending.resolve(data.result);
            }
        }
    }

    private async answer(port: MessagePort, request: Record<string, unknown>): Promise<void> {
        const replyTo = request.id as number;
        if (typeof replyTo !== "number") {
            return;
        }
        let reply: HostToWorkerReply;
        try {
            const found = findMethod(request.module, request.call);
            reply = typeof found === "string" ? { replyTo, err: found } :
                { replyTo, result: await found.call(this.principal, request.args) };
        } catch (error) {
            reply = { replyTo, err: describe(error) };
        }
        try {
            port.postMessage(reply);
        } catch (error) {
            // Something that cannot be copied to the worker: say so, rather
            // than leave the extension waiting for ever
            const name = JSON.stringify([request.module, request.call]);
            console.warn("Cannot send the answer of", name, error);
            const failure: HostToWorkerReply = {
                replyTo,
                err: `The answer of ${name} cannot be sent to extension code: ` +
                    ("err" in reply ? "an error that is not text" : (error as Error).message)
            };
            port.postMessage(failure);
        }
    }
}

/** The `sandbox` service. */
export default function createSandboxService() {
    // The page may have run another application before (the project picker)
    removeFrame();
    return { Sandbox, prepareFrame, removeFrame };
}
