import type { ExpandedConfiguration } from "../../../types/config";
import type { ZedConfigModule } from "../../../types/sandbox";
import { allow, method, type HostModule } from "../api.ts";
import { preferenceRefusal } from "../policy.ts";
import { number, setting, text } from "../validate.ts";

const name = text(100);

export default {
    getPreference: method([name], (caller, preference) =>
        zed.getService("config").getPreference(preference, zed.getService("editor").getActiveSession())),
    getPreferences: method([], () => zed.getService("config").getPreferences()),
    setPreference: method([name, setting], async (caller, preference, value) => {
        allow(preferenceRefusal(preference, value));
        await zed.getService("config").setPreference(preference, value);
    }),
    getMode: method([name], (caller, modeName) => {
        const modes = zed.getService("config").getModes();
        return Object.hasOwn(modes, modeName) ? modes[modeName] : undefined;
    }),
    togglePreference: method([name], (caller, preference) => {
        allow(preferenceRefusal(preference));
        return zed.getService("config").togglePreference(preference, zed.getService("editor").getActiveSession());
    }),
    incrementInteger: method([name, number()], (caller, preference, amount) => {
        allow(preferenceRefusal(preference));
        return zed.getService("config").incrementInteger(preference, amount, zed.getService("editor").getActiveSession());
    }),
    get: method([name], (caller, section) => {
        const configuration = zed.getService("config").getConfiguration();
        return Object.hasOwn(configuration, section) ? configuration[section as keyof ExpandedConfiguration] : undefined;
    }),
    reload: method([], async () => {
        // Resolves with nothing: the config service cannot be sent to a sandbox
        await zed.getService("config").loadConfiguration("extension");
    })
} satisfies HostModule<ZedConfigModule>;
