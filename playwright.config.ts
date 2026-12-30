import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// Uses an installed Chrome; no browser download is needed. CHROME_PATH
// overrides, and machines without /usr/bin/google-chrome use the "chrome"
// channel (the normally installed Google Chrome).
const chromePath = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
// The same tests run against the dev server and against the built site
const devPort = 4173;
const builtPort = 4174;
// The extension tests again, on the two static sites (tests/static_server.ts)
const staticPort = 4176;
const STATIC_ONLY = ["static_headers.spec.ts", "release.spec.ts"];
const SERVE = ["serve.spec.ts", "serve_editor.spec.ts", "serve_network.spec.ts", "serve_popup.spec.ts", "serve_reload.spec.ts"];
const browser = existsSync(chromePath) ? { executablePath: chromePath } : {};

// Playwright starts Chrome without partitioned storage, which every user has. A
// service worker that wrongly serves a frame of another site would pass. The
// last --disable-features counts: this one is Playwright's own list, shortened to
// what matters here and without ThirdPartyStoragePartitioning. serve.spec.ts
// checks that it works
const PARTITIONED = "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,MediaRouter,Translate,OptimizationHints";

export default defineConfig({
    testDir: "tests",
    // One at a time, so the performance numbers are not skewed
    workers: 1,
    timeout: 60_000,
    reporter: [["list"]],
    use: {
        headless: true,
        viewport: { width: 1280, height: 720 },
        ...(existsSync(chromePath)
            ? { launchOptions: browser }
            : { channel: "chrome" })
    },
    projects: [
        { name: "dev", testIgnore: STATIC_ONLY, use: { baseURL: `http://localhost:${devPort}` } },
        { name: "built", testIgnore: STATIC_ONLY, use: { baseURL: `http://localhost:${builtPort}` } },
        {
            name: "static",
            testMatch: ["checking.spec.ts", "first_load.spec.ts", "first_run.spec.ts", ...SERVE, "isolation.spec.ts", "manifest.spec.ts", "preferences.spec.ts", "preview_theme.spec.ts", "security.spec.ts",
                "smoke.spec.ts", ...STATIC_ONLY],
            // It expects the redirect from the sandbox's root, which cannot be
            // made for http addresses; static_sites.spec.ts covers its rules
            grepInvert: /each host name serves only its part/,
            use: { baseURL: `http://localhost:${staticPort}` }
        },
        {
            name: "partitioned",
            testMatch: SERVE,
            use: {
                baseURL: `http://localhost:${staticPort}`,
                launchOptions: { ...browser, args: [PARTITIONED] }
            }
        }
    ],
    webServer: [
        {
            command: `npm run dev -- --port ${devPort} --strictPort`,
            url: `http://localhost:${devPort}/editor.html`,
            reuseExistingServer: false
        },
        {
            command: `npm run build && npm run preview -- --port ${builtPort} --strictPort`,
            url: `http://localhost:${builtPort}/editor.html`,
            reuseExistingServer: false
        },
        // Started after the one above, which builds what it serves
        {
            command: `node --experimental-strip-types tests/static_server.ts ${staticPort}`,
            url: `http://localhost:${staticPort}/editor.html`,
            reuseExistingServer: false,
            timeout: 120_000,
            // It has a temporary folder to remove
            gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 }
        }
    ]
});
