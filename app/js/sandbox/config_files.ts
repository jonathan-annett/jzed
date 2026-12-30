/** Writes to the user's configuration on behalf of extension code, under the rules of `policy.ts`. */
import { allow, Refused } from "./api.ts";
import { cleanPackageJson, configWrite, userJsonRefusal } from "./policy.ts";
import { packageOf, type Principal } from "./principal.ts";

/** JSON5 is a classic script of the page (dep/json5.js) */
function parse(text: string): unknown {
    return (globalThis as unknown as { JSON5: { parse(text: string): unknown } }).JSON5.parse(text);
}

/**
 * Must be called just before a configuration file is written or deleted
 * (`content` undefined). Throws if that is not allowed; otherwise returns the
 * content to write, which can differ from what was given.
 */
export async function checkConfigWrite(
    caller: Principal, path: string, content: string | undefined, inProject = false
): Promise<string> {
    const plan = configWrite(caller, path, inProject);
    if ("refused" in plan) {
        throw new Refused(plan.refused);
    }
    let result = content ?? "";
    if (plan.content === "user.json") {
        if (content === undefined) {
            throw new Refused("Extensions cannot delete " + path);
        }
        allow(userJsonRefusal(caller, await zed.getService("configfs").readFile("/user.json"), content, parse));
    } else if (plan.content === "package.json" && content !== undefined) {
        result = cleanPackageJson(path, content, parse);
    }
    const changed = packageOf(path);
    if (changed !== null) {
        // From now on its code no longer counts as Zed's own
        zed.getService("config").packageChanged(changed);
    }
    return result;
}
