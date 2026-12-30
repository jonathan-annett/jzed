/**
 * Which languages ACE's own workers check, and how the configuration reaches
 * them. THIS IS THE ONE PLACE that says so; for every language that is not in
 * the table, and for checkers that a user or a package adds, the `check`
 * handlers run in the sandbox as before.
 *
 * The configuration, which can come from the opened project, only ever adds
 * settings of the few kinds read here. What runs is always one of the files in
 * the table. Nothing here touches the page.
 */
import type { ACE_WORKERS } from "../../ace_files.ts";
import { JAVASCRIPT_CHECKER } from "../../ace_files.ts";
import type { ZedMode } from "../../types/config";
import type { Annotation } from "../../types/sandbox";

type Options = Readonly<Record<string, unknown>>;

interface AceCheck {
    /** The script of the worker, as a path on the site. */
    readonly file: string;
    /** The module in it that checks, and the name of its class. */
    readonly module: string;
    readonly className: string;
    /**
     * Characters of the largest document that it checks. The whole text is
     * checked after each pause in typing, and time and memory grow with it: at
     * most about 2 seconds and 300 MB here, measured in Chrome on a two-core
     * server with generated code. A slow laptop was not measured and will need
     * several times as long.
     */
    readonly maxLength: number;
    /** The checker that this mode had, as its script in the configuration filesystem. It no longer runs. */
    readonly replaces?: string;
    /** Only for file names that match. */
    readonly files?: RegExp;
    /** What the worker is told, from the options that the configuration has for the old checker. */
    readonly settings?: (options: Options) => object;
    /** Options with which the old checker goes on checking instead, as ACE's cannot do what they ask for. */
    readonly keepsOld?: (options: Options) => boolean;
    /** Leaves out the findings that these options turned off. */
    readonly accepts?: (finding: Finding, options: Options) => boolean;
}

/** What a worker reports; not checked. */
interface Finding {
    readonly row?: unknown;
    readonly column?: unknown;
    readonly text?: unknown;
    readonly type?: unknown;
    readonly code?: unknown;
    /** From the XQuery worker, which has a form of its own. */
    readonly pos?: { readonly sl?: unknown; readonly sc?: unknown };
    readonly message?: unknown;
    readonly level?: unknown;
}

const check = (name: typeof ACE_WORKERS[number], className: string, more: Partial<AceCheck> = {}): AceCheck =>
    ({ file: `ace/worker-${name}.js`, module: `ace/mode/${name}_worker`, className, maxLength: 1_000_000, ...more });

/** Options of JSHint that ask for warnings, or names, that ACE's checker does not have. */
const ONLY_JSHINT = [
    "bitwise", "camelcase", "curly", "eqeqeq", "es3", "forin", "freeze", "immed", "latedef", "maxcomplexity",
    "maxdepth", "maxlen", "maxparams", "maxstatements", "newcap", "noarg", "noempty", "nonbsp", "nonew", "plusplus",
    "quotmark", "strict", "dojo", "mootools"
];

/** Options of JSHint that define the names of an environment, and what ACE's checker calls it. */
const ENVIRONMENTS: Readonly<Record<string, string>> = {
    browser: "browser", couch: "couch", jquery: "jquery", mocha: "mocha", node: "node", phantom: "phantomjs",
    prototypejs: "prototypejs", rhino: "rhino", shelljs: "shelljs", worker: "worker", wsh: "wsh", yui: "yui"
};

const own = (options: Options, name: string): unknown => Object.hasOwn(options, name) ? options[name] : undefined;

/** The names in the options `globals` and `predef`: a list, or an object with the names as keys. */
function globalNames(options: Options): string[] {
    return ["globals", "predef"].flatMap((option) => {
        const value = own(options, option);
        return Array.isArray(value) ? value : value && typeof value === "object" ? Object.keys(value) : [];
    }).filter((name): name is string => typeof name === "string" && /^[\w$]{1,100}$/.test(name) && name !== "__proto__");
}

const javascript = (replaces: string): AceCheck => ({
    file: JAVASCRIPT_CHECKER,
    module: "ace/mode/javascript_worker",
    className: "JavaScriptWorker",
    maxLength: 1_000_000,
    replaces,
    keepsOld: (options) => ONLY_JSHINT.some((name) => own(options, name)),
    settings: (options) => ({
        "no-undef": own(options, "undef") !== false,
        "no-unused-vars": own(options, "unused") !== false,
        env: Object.fromEntries(Object.entries(ENVIRONMENTS).filter(([name]) => own(options, name) === true)
            .map(([, environment]) => [environment, true])),
        globals: Object.fromEntries(globalNames(options).map((name) => [name, "readonly"]))
    })
});

/** Rules of CSSLint, which can be turned off, and what they are called now. */
const CSS_RULES: Readonly<Record<string, string>> = {
    emptyRules: "empty-rules", unknownProperties: "known-properties", vendorPrefix: "vendor-prefix",
    compatibleVendorPrefixes: "compatible-vendor-prefixes"
};

const PACKAGES = "/packages/gh/zedapp";
const xml = check("xml", "Worker", { maxLength: 500_000 });
const xquery = check("xquery", "XQueryWorker", { maxLength: 100_000 });

/** The languages, by the name of their mode. A Map, as names can come from a project. */
export const ACE_CHECKS: ReadonlyMap<string, AceCheck> = new Map(Object.entries({
    coffee: check("coffee", "Worker", { maxLength: 100_000, replaces: "/default/mode/coffee/check.js" }),
    css: check("css", "Worker", {
        replaces: PACKAGES + "/css-mode/check.js",
        accepts: ({ code }, options) => typeof code !== "string" || !Object.hasOwn(CSS_RULES, code) ||
            own(options, CSS_RULES[code]!) !== false
    }),
    html: check("html", "Worker"),
    javascript: javascript(PACKAGES + "/javascript-mode/check.js"),
    json: check("json", "JsonWorker", { replaces: PACKAGES + "/json-mode/check.js" }),
    jsoniq: xquery,
    jsx: javascript(PACKAGES + "/jsx-mode/check.js"),
    less: check("css", "Worker", { settings: () => ({ mode: "less" }) }),
    lua: check("lua", "Worker", { replaces: "/default/mode/lua/check.js" }),
    php: check("php", "PhpWorker", { replaces: PACKAGES + "/php-mode/check.js" }),
    plist: xml,
    // The mode "sass" is for both ways of writing it; ACE only checks this one
    sass: check("css", "Worker", { files: /\.scss$/i, settings: () => ({ mode: "scss" }) }),
    svg: xml,
    xml,
    xquery,
    xsl: xml,
    yaml: check("yaml", "YamlWorker", { maxLength: 500_000 })
}));

/** The most findings shown for one document. */
export const MAX_FINDINGS = 1000;

/** What checks a document, and with which settings. */
export interface CheckPlan {
    readonly check: AceCheck;
    readonly options: Options;
    readonly settings: object | undefined;
}

/**
 * How ACE checks this document, or null if it does not: it has no worker for the
 * language, or the configuration names another checker in place of the shipped
 * one, or asks the shipped one for something that only it can do.
 */
export function planCheck(mode: ZedMode | undefined, filename: string): CheckPlan | null {
    const check = mode && ACE_CHECKS.get(mode.language);
    if (!check || check.files && !check.files.test(filename)) {
        return null;
    }
    let options: Options = {};
    if (check.replaces) {
        const command = mode.commands["Tools:Check"];
        if (command?.scriptUrl !== check.replaces) {
            return null;
        }
        if (command.options && typeof command.options === "object") {
            options = command.options as Options;
        }
        if (check.keepsOld?.(options)) {
            return null;
        }
    }
    return { check, options, settings: check.settings?.(options) };
}

/** Whether ACE checks this document in place of this command. */
export function isReplaced(mode: ZedMode | undefined, filename: string, commandName: string): boolean {
    const replaces = planCheck(mode, filename)?.check.replaces;
    return !!replaces && mode?.commands[commandName]?.scriptUrl === replaces;
}

/** What the worker said, as the editor shows it. `line` gives the text of a row. */
export function readFindings({ check, options }: CheckPlan, reported: unknown, line: (row: number) => string): Annotation[] {
    const maximum = own(options, "maxerr");
    const findings = (Array.isArray(reported) ? reported : [])
        .filter((finding: unknown): finding is Finding => typeof finding === "object" && finding !== null)
        .filter((finding) => check.accepts?.(finding, options) ?? true)
        .map(({ row, column, text, type, pos, message, level }): Annotation => {
            const at = { row: Number(row ?? pos?.sl) || 0, column: Number(column ?? pos?.sc) || 0 };
            const end = check.file === JAVASCRIPT_CHECKER ? wordEnd(line(at.row), at.column) : undefined;
            return {
                ...at,
                // Babel and the Lua parser add the place, which is shown already;
                // XQuery lines about everything that could have been there
                text: String(text ?? message ?? "").replace(/\nwhile expecting [^]*/, "").replace(/ \(\d+:\d+\)$/, "").replace(/^\[\d+:\d+\] /, ""),
                type: String(type ?? level ?? "error"),
                ...(end === undefined ? {} : { endColumn: end })
            };
        });
    const rank = ({ type }: Annotation) => ["error", "warning"].indexOf(type) + 1 || 3;
    return findings.length <= MAX_FINDINGS && !maximum ? findings :
        // Sorting is stable: in the order of the text otherwise
        findings.sort((a, b) => rank(a) - rank(b))
            .slice(0, typeof maximum === "number" && maximum > 0 ? Math.min(maximum, MAX_FINDINGS) : MAX_FINDINGS);
}

/** Where the word that starts at `column` ends, to underline it; nothing if there is none. */
function wordEnd(text: string, column: number): number | undefined {
    const word = /^#?[\w$\u0080-\uffff]+/.exec(text.slice(column, column + 200));
    return word ? column + word[0].length : undefined;
}
