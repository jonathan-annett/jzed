/**
 * The named sandboxes. A command runs in the sandbox its definition names, but
 * sandboxes are never shared between principals (see `sandbox/principal.ts`):
 * the code of one package cannot see or influence that of another.
 */
import type { ZedSession } from "../types/ace";
import type { CommandSpec, InputableName } from "../types/config";
import type { SandboxInstance } from "../types/platform";
import type { CommandContext, SandboxesService, ZedPlugin } from "../types/services";
import options_ from "./lib/options.js";
import { scriptOf } from "./sandbox/host.ts";
import { allow } from "./sandbox/api.ts";
import { documentRefusal } from "./sandbox/policy.ts";
import { inConfigProject } from "./sandbox/run_command.ts";
import { isRestricted, packageOfUri, packagePrincipal, principalFor, type Principal } from "./sandbox/principal.ts";
import { debug } from "./lib/debug_log.ts";

const opts = options_ as { get(name: string): unknown };

/** How long an unused sandbox is kept, in milliseconds. */
const IDLE = 120 * 1000;

const plugin: ZedPlugin<"sandbox" | "command" | "eventbus", "sandboxes"> = (options, imports, register) => {
    const { Sandbox, prepareFrame, removeFrame } = imports.sandbox;
    const inputables: Partial<Record<InputableName, (session: ZedSession) => unknown>> = {};
    const sandboxes = new Map<string, SandboxInstance>();
    // Which extension produced a result, for results that name commands to run
    const authors = new WeakMap<object, Principal>();

    function principalOf(spec: CommandSpec, caller: Principal | undefined): Principal {
        if (caller && isRestricted(caller)) {
            return caller;
        }
        const config = zed.getService("config");
        return principalFor(scriptOf(spec), config.getOrigin(spec), config.isShippedPackage);
    }

    function get(principal: Principal, name: string): SandboxInstance {
        // Not joined by hand: neither part may be mistaken for the other
        const key = JSON.stringify([principal.id, name]);
        let sandbox = sandboxes.get(key);
        if (!sandbox) {
            debug("Creating sandbox", key);
            sandbox = new Sandbox(principal, key);
            sandboxes.set(key, sandbox);
        }
        sandbox.lastUse = Date.now();
        return sandbox;
    }

    function destroyWhere(test: (sandbox: SandboxInstance) => boolean, reason: string): void {
        for (const [key, sandbox] of sandboxes) {
            if (test(sandbox)) {
                debug("Destroying sandbox", key);
                sandbox.destroy(reason);
                sandboxes.delete(key);
            }
        }
    }

    setInterval(() => {
        destroyWhere((sandbox) => !sandbox.busy && (sandbox.lastUse ?? 0) < Date.now() - IDLE, "The sandbox was not in use");
    }, 20_000);

    const api: SandboxesService = {
        hook() {
            if (opts.get("url")) {
                // While the project loads, so that the first command need not
                // wait. The project picker runs no extensions
                prepareFrame();
            }
            // The code of a package that was removed stops running
            imports.eventbus.on("configchanged", (config) => {
                const installed = new Set((config.getConfiguration().packages ?? [])
                    .map((uri) => packagePrincipal(packageOfUri(uri) ?? "").id));
                destroyWhere(({ principal }) => principal.kind === "package" && !installed.has(principal.id),
                    "The package was removed");
            });
        },
        defineInputable(name, produce) {
            inputables[name] = produce;
        },
        getInputable(session, name) {
            return Object.hasOwn(inputables, name) ? inputables[name as InputableName]?.(session) : undefined;
        },
        async execCommand(name, spec, session, context: CommandContext = {}) {
            const principal = principalOf(spec, context.caller);
            // The inputs of a command hold the document's text
            allow(documentRefusal(principal, session.filename, false, inConfigProject()));
            const result = await get(principal, String(spec.sandbox || "default")).execCommand(spec, session, context.info);
            for (const item of Array.isArray(result) ? result : []) {
                if (typeof item === "object" && item !== null) {
                    authors.set(item, principal);
                }
            }
            return result;
        },
        authorOf(result) {
            return authors.get(result);
        }
    };

    imports.command.define("Sandbox:Reset", {
        doc: "Reload all sandbox code. If you've made changes to a jZed extension in your sandbox, " +
            "you must run this for those changes to take effect.",
        exec() {
            destroyWhere(() => true, "The sandbox was reset");
            // Also gets a frame that stopped working out of the way
            removeFrame();
        },
        readOnly: true
    });

    register(null, { sandboxes: api });
};
plugin.consumes = ["sandbox", "command", "eventbus"];
plugin.provides = ["sandboxes"];
export default plugin;
