import type { HostLogApi } from "../../../types/sandbox";
import { method, type HostModule } from "../api.ts";
import { anything, text } from "../validate.ts";

export default {
    log: method([text(10), anything], async (caller, level, args) => {
        const known = (["log", "warn", "error", "info"] as const).find((name) => name === level) ?? "log";
        console[known]("[Sandbox]", ...(Array.isArray(args) ? args : [args]));
    })
} satisfies HostModule<HostLogApi>;
