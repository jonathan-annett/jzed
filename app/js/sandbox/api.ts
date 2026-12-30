/** How the modules in `zed/` describe the methods that extension code can call. */
import type { Principal } from "./principal.ts";
import { checkArguments, type Checks } from "./validate.ts";

/** One method. `call` checks the arguments before anything else happens. */
export interface ApiMethod {
    call(caller: Principal, args: unknown): unknown;
}

/** The host side of a `zed/*` module: a method for each member of its contract. */
export type HostModule<Contract> = { [Name in keyof Contract]-?: ApiMethod };

/** Defines a method by the checks on its arguments and what it does with them for a caller. */
export function method<A extends unknown[]>(
    checks: [...Checks<A>],
    run: (caller: Principal, ...args: A) => unknown
): ApiMethod {
    return {
        call: (caller, args) => run(caller, ...checkArguments<A>(checks as Checks<A>, args))
    };
}

/** Thrown when the policy forbids something. The message goes to the extension and the console. */
export class Refused extends Error {}

/** Throws unless `reason` is `null`. */
export function allow(reason: string | null): void {
    if (reason !== null) {
        throw new Refused(reason);
    }
}
