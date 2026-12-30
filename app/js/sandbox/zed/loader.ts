import type { HostLoaderApi } from "../../../types/sandbox";
import { allow, method, Refused, type HostModule } from "../api.ts";
import { moduleRefusal } from "../policy.ts";
import { path } from "../validate.ts";

/** Only used by the sandbox itself, to load modules. */
export default {
    source: method([path], async (caller, file) => {
        if (!/^https?:/i.test(file)) {
            allow(moduleRefusal(caller, file, zed.getService("config").isShippedPackage));
            return zed.getService("configfs").readFile(file);
        }
        // A script of the user's own choice, and what it requires from the same server
        if (caller.kind !== "remote" || caller.id !== "remote:" + new URL(file).origin ||
            zed.getService("config").getUserPreference("allowRemoteScripts") !== true) {
            throw new Refused("Scripts from other servers are not allowed here: " + file);
        }
        const response = await fetch(file, { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
        if (!response.ok) {
            throw new Error(`${file}: status ${response.status}`);
        }
        return response.text();
    })
} satisfies HostModule<HostLoaderApi>;
