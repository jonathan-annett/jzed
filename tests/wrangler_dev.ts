/** Runs `wrangler dev` for tests. Also read by `static_server.ts`, which Node runs directly. */
import { spawn, type ChildProcess } from "node:child_process";

/** A running `wrangler dev`. */
export interface WranglerDev {
    readonly process: ChildProcess;
    /** Everything it has printed so far. */
    output(): string;
    stop(): void;
}

/**
 * Serves `assets` as `config` says, on `port` of 127.0.0.1. With `detached`,
 * it gets a process group of its own, which `stop` ends as a whole. `assets` is
 * null for a Worker that is a script and has none; `more` are further arguments.
 */
export function startWrangler(config: string, assets: string | null, port: number, detached = true, more: readonly string[] = []): WranglerDev {
    const files = assets === null ? [] : ["--assets", assets];
    const child = spawn("npx", ["wrangler", "dev", "--local", "-c", config, ...files, "--ip", "127.0.0.1", "--port", String(port), ...more], {
        detached,
        stdio: ["ignore", "pipe", "pipe"],
        // CLOUDFLARE_CF_FETCH_ENABLED: without it, it asks a Cloudflare server where this computer is
        env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_CF_FETCH_ENABLED: "false", CI: "true", NO_COLOR: "1", FORCE_COLOR: "0" }
    });
    let output = "";
    child.stdout?.on("data", (data) => (output += data));
    child.stderr?.on("data", (data) => (output += data));
    return {
        process: child,
        output: () => output,
        stop() {
            if (child.pid && child.exitCode === null) {
                if (detached) {
                    process.kill(-child.pid);
                } else {
                    child.kill();
                }
            }
        }
    };
}
