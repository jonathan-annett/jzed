/**
 * What the headers of the static sites make the browser refuse, for the
 * Playwright project "static" only (see `static_server.ts`): proof that they
 * work when they come from `_headers` files and no script.
 */
import { expectNotEmbeddable } from "./embedding";
import { test, expect, openProject } from "./fixtures";

test("neither the editor nor the sandbox frame can be embedded by another page", async ({ page, baseURL, problems }) => {
    const sandbox = baseURL!.replace("localhost", "sandbox.localhost");
    await expectNotEmbeddable(page, [`${sandbox}/sandbox/frame.html`, `${sandbox}/sandbox/preview.html`, `${baseURL}/editor`]);
    problems.errors.length = 0;
});

test("the editor page runs no inline script and frames only the sandbox", async ({ page, problems }) => {
    await openProject(page, "scratch:");
    const blocked = await page.evaluate(async () => {
        const found: string[] = [];
        document.addEventListener("securitypolicyviolation", (event) => found.push(event.effectiveDirective));
        const script = document.createElement("script");
        script.textContent = "window.injected = true";
        const frame = document.createElement("iframe");
        // Another origin, on this machine: Chrome connects to the host of a frame
        // even when the policy then blocks it
        frame.src = "http://localhost:9/";
        document.body.append(script, frame);
        await new Promise((resolve) => setTimeout(resolve, 500));
        frame.remove();
        return { found: [...new Set(found)].sort(), injected: "injected" in window };
    });
    expect(blocked).toEqual({ found: ["frame-src", "script-src-elem"], injected: false });
    problems.errors.length = 0;
});
