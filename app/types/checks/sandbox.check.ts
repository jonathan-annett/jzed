/**
 * Compile-time proof that the extension side of the `zed/*` API has the members
 * that the contracts describe. Never imported by the application. The host
 * side (`app/js/sandbox/zed/`) declares its contracts itself.
 */
import extConfig from "../../config/api/zed/config.js";
import extConfigFs from "../../config/api/zed/config_fs.js";
import extDb from "../../config/api/zed/db.js";
import extFs from "../../config/api/zed/fs.js";
import extHttp from "../../config/api/zed/http.js";
import extPreview from "../../config/api/zed/preview.js";
import extSession from "../../config/api/zed/session.js";
import extSymbol from "../../config/api/zed/symbol.js";
import extUi from "../../config/api/zed/ui.js";
import type { ExtensionModules } from "../sandbox";

/** `true` when both types have the same member names. */
type SameMembers<A, B> = [Exclude<keyof A, keyof B> | Exclude<keyof B, keyof A>] extends [never]
    ? true
    : { differing: Exclude<keyof A, keyof B> | Exclude<keyof B, keyof A> };

function sameMembers<T extends true>(): T | void {}


sameMembers<SameMembers<typeof extConfig, ExtensionModules["zed/config"]>>();
sameMembers<SameMembers<typeof extConfigFs, ExtensionModules["zed/config_fs"]>>();
sameMembers<SameMembers<typeof extDb, ExtensionModules["zed/db"]>>();
sameMembers<SameMembers<typeof extFs, ExtensionModules["zed/fs"]>>();
sameMembers<SameMembers<typeof extHttp, ExtensionModules["zed/http"]>>();
sameMembers<SameMembers<typeof extPreview, ExtensionModules["zed/preview"]>>();
sameMembers<SameMembers<typeof extSession, ExtensionModules["zed/session"]>>();
sameMembers<SameMembers<typeof extSymbol, ExtensionModules["zed/symbol"]>>();
sameMembers<SameMembers<typeof extUi, ExtensionModules["zed/ui"]>>();
