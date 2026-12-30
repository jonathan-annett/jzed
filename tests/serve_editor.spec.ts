/**
 * The static server from the editor's commands: starting, stopping, the
 * question for projects that are not trusted, and what a hostile site cannot
 * do. docs/static-server.md, stage C. The serving site itself, and what
 * goes over the network, are in serve.spec.ts and serve_network.spec.ts.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { runInSandbox, SETTLE, writeFile, writeUserConfig } from "./extension";
import { activeSession, expect, gotoFile, openProject, runCommand, test, waitForProject } from "./fixtures";
import { openFolder, read, write } from "./local_folder";
import { sharedFolder } from "./session_relay";
import { notice, openSite, question, START, startServing, status, STOP, trust } from "./serve_editor";

const PNG = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65,
    84, 120, 156, 99, 248, 255, 255, 255, 127, 0, 9, 251, 3, 253, 5, 67, 69, 202, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];
/** Without it every page asks for one, which is not there */
const ICON = "<link rel=icon href=data:,>";

/** The scratch project with these files */
async function scratch(page: Page, files: Record<string, string>) {
    await openProject(page, "scratch:");
    for (const [path, content] of Object.entries(files)) {
        await writeFile(page, "fs", path, content);
    }
}

test("a folder is served as a site, with the text that is on screen, and stays as it is", async ({ page }) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));
    await openFolder(page, {
        "/index.html": `<!doctype html>${ICON}<link rel=stylesheet href=css/site.css><h1>Home</h1><img id=image src=img/dot.png>
            <audio src=a.wav preload=metadata></audio><script type=module src=js/main.js></script>`,
        "/css/site.css": "h1 { color: rgb(1, 2, 3) }",
        "/js/main.js": `import { name } from "./part.mjs"; const data = await (await fetch("../data/a.json")).json(); document.title = name + data.value;`,
        "/js/part.mjs": `export const name = "loaded ";`,
        "/data/a.json": `{"value": 42}`
    });
    await write(page, "/img/dot.png", PNG);
    // 20 seconds of silence
    const size = 160_000;
    const text = (value: string) => [...value].map((character) => character.charCodeAt(0));
    const number = (value: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (value >> (8 * i)) & 255);
    await write(page, "/a.wav", [...text("RIFF"), ...number(36 + size, 4), ...text("WAVEfmt "), ...number(16, 4), ...number(1, 2), ...number(1, 2),
        ...number(8000, 4), ...number(8000, 4), ...number(1, 2), ...number(8, 2), ...text("data"), ...number(size, 4), ...new Array(size).fill(128)]);
    await trust(page);

    // Nothing of the server is loaded before it is used
    const server = () => requested.filter((path) => /serving|project_server|question/.test(path));
    expect(server()).toEqual([]);
    const control = await startServing(page, null);
    expect(server()).not.toEqual([]);
    // Trusted: not asked, and that code is not even loaded
    expect(server().filter((path) => path.includes("question"))).toEqual([]);
    await expect(control.locator("h1")).toHaveText("project");
    await expect(control.locator("#network")).toContainText("Allowed");
    const address = (await control.locator("#address").textContent())!;
    expect(address).toMatch(/^http:\/\/[a-z2-7]{26}-static\.localhost:\d+\/$/);
    await expect(notice(page)).toContainText(`Serving “project” at ${address}`);

    const site = await openSite(control);
    expect(site.url()).toBe(address);
    await expect(site).toHaveTitle("loaded 42");
    await expect(site.locator("h1")).toHaveCSS("color", "rgb(1, 2, 3)");
    expect(await site.evaluate(() => (document.getElementById("image") as HTMLImageElement).naturalWidth)).toBe(1);
    expect(await site.evaluate(async () => {
        const audio = document.querySelector("audio")!;
        const event = (name: string) => new Promise((resolve) => audio.addEventListener(name, resolve, { once: true }));
        if (audio.readyState < 1) {
            await event("loadedmetadata");
        }
        const seeked = event("seeked");
        audio.currentTime = 15;
        await seeked;
        return [Math.round(audio.duration), audio.currentTime];
    })).toEqual([20, 15]);

    // Typed and not saved: served, and not written because of that
    await page.bringToFront();
    await page.evaluate(() => {
        const config = window.zed!.getService("config");
        const real = config.getPreference;
        config.getPreference = (name: string) => name === "saveTimeout" ? 0 : real.call(config, name);
    });
    await gotoFile(page, "/data/a.json");
    await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().getSession().setValue(`{"value": 43}`));
    await site.reload();
    await expect(site).toHaveTitle("loaded 43");
    expect((await activeSession(page)).dirty).toBe(true);
    expect(await read(page, "/data/a.json")).toBe(`{"value": 42}`);
});

test("a project that is not trusted is asked about, and Cancel is what Enter and Escape do", async ({ page, context }) => {
    await scratch(page, { "/index.html": ICON });
    for (const answer of ["Escape", "Enter", "Cancel"]) {
        await runCommand(page, START);
        const dialog = question(page);
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
        if (answer === "Cancel") {
            await dialog.getByRole("button", { name: "Cancel" }).click();
        } else {
            await page.keyboard.press(answer);
        }
        await expect(dialog).toHaveCount(0);
        expect(await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().isFocused())).toBe(true);
    }
    expect(context.pages()).toHaveLength(1);
    await expect(notice(page)).toHaveCount(0);

    await runCommand(page, START);
    const dialog = question(page);
    expect((await dialog.innerText()).split("\n").filter(Boolean)).toEqual([
        "Serve a project you have not trusted?", "Test",
        "Its pages run their own code in your browser. That code can read every file in this project and, with network access, " +
            "send them anywhere. It cannot reach the editor or your other projects.",
        "Serve with network", "For sites that load fonts, libraries or data from elsewhere.",
        "Serve, blocking most network access", "Stops ordinary requests. A page built to get data out can still do it.",
        "Serving does not make the project trusted. Trusting it is a separate step: you are asked first, and nothing is served.",
        "Trust this project...", "Cancel"
    ]);
    // The other two are not ready for a click that was meant for something else, and can be reached with Tab
    await expect(dialog.getByRole("button", { name: "Serve with network" })).toBeEnabled();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Serve with network" })).toBeFocused();
    const [control] = await Promise.all([context.waitForEvent("page"), page.keyboard.press("Enter")]);
    await expect(control.locator("#status")).toHaveText("Serving");
    // Serving is not trusting
    expect(await page.evaluate(() => localStorage.getItem("zedTrustedProjects"))).toBeNull();
});

const trustDialog = (page: Page) => page.locator("#trust-dialog");
const trusted = (page: Page) => page.evaluate(() => localStorage.getItem("zedTrustedProjects"));

for (const kind of ["scratch project", "folder"] as const) {
    test(`the question of a ${kind} leads to the one about trust, and only its answer trusts; nothing is served by itself`, async ({ page, context }) => {
        const files = { "/index.html": `${ICON}<h1>Home</h1>`, "/zedconfig.json": `{ commands: { "Project:Hello": { scriptUrl: "/default/command/goto.js" } } }` };
        await (kind === "folder" ? openFolder(page, files) : scratch(page, files));
        const url = new URL(page.url()).searchParams.get("url")!;
        const unserved = async () => {
            expect(context.pages()).toHaveLength(1);
            await expect(notice(page)).toHaveCount(0);
        };
        const press = async (how: "click" | "keys") => {
            await runCommand(page, START);
            const button = question(page).getByRole("button", { name: "Trust this project..." });
            await expect(button).toBeEnabled();
            if (how === "click") {
                await button.click();
            } else {
                // The last but one, in front of Cancel
                await page.keyboard.press("Shift+Tab");
                await expect(button).toBeFocused();
                await page.keyboard.press("Enter");
            }
            await expect(question(page)).toHaveCount(0);
            await expect(trustDialog(page)).toContainText("Trust this project?");
            await expect(trustDialog(page)).toContainText(url);
            expect(await trusted(page)).toBeNull();
            await unserved();
        };

        await press("click");
        await page.locator("#trust-cancel").click();
        await expect(trustDialog(page)).toHaveCount(0);
        expect(await page.evaluate(() => window.zed!.getService("editor").getActiveEditor().isFocused())).toBe(true);
        await press("keys");
        // The key that pressed the button does not answer the next question, nor does another
        await page.keyboard.press("Enter");
        await expect(trustDialog(page)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(trustDialog(page)).toHaveCount(0);
        expect(await trusted(page)).toBeNull();
        await unserved();
        // Still asked
        await runCommand(page, START);
        await expect(question(page)).toBeVisible();
        await page.keyboard.press("Escape");

        await press("click");
        await Promise.all([page.waitForEvent("load"), page.locator("#trust-confirm").click()]);
        await waitForProject(page);
        expect(JSON.parse((await trusted(page))!)).toEqual({ [url]: true });
        // Only when the user starts it, and then without the question
        await page.waitForTimeout(1500);
        await unserved();
        await expect(question(page)).toHaveCount(0);
        const site = await openSite(await startServing(page, null));
        await expect(site.locator("h1")).toHaveText("Home");
    });
}

test("the buttons of the question that do something cannot be pressed at once", async ({ page, context }) => {
    await scratch(page, { "/index.html": ICON });
    // The page's clock, so that nothing depends on how fast this runs
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 60_000);
    await page.evaluate(() => {
        const edit = window.zed!.getService("editor").getActiveEditor();
        window.zed!.getService("command").exec("Tools:Static Server:Start", edit, edit.getSession());
    });
    const buttons = ["Serve with network", "Serve, blocking most network access", "Trust this project..."]
        .map((name) => question(page).getByRole("button", { name }));
    const allAre = async (state: "disabled" | "enabled") => {
        for (const button of buttons) {
            await (state === "disabled" ? expect(button).toBeDisabled() : expect(button).toBeEnabled());
        }
    };
    await allAre("disabled");
    await page.clock.runFor(499);
    await allAre("disabled");
    for (const button of buttons) {
        await button.click({ force: true });
    }
    await expect(question(page)).toBeVisible();
    await expect(trustDialog(page)).toHaveCount(0);
    expect(context.pages()).toHaveLength(1);
    await page.clock.runFor(1);
    await allAre("enabled");
    // Nor by a script
    await buttons[2]!.evaluate((button) => (button as HTMLElement).click());
    await expect(question(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(question(page)).toHaveCount(0);
});

test("trust is not offered for a project that cannot be trusted", async ({ page }) => {
    // A shared session is the only such project, and it is refused before the question
    await sharedFolder(page, { "a.txt": "one\n" }, ["a.txt"]);
    await runCommand(page, START);
    await expect(page.locator("#data-notices")).toContainText("This project cannot be served.");
    await expect(question(page)).toHaveCount(0);

    // Should one be served some day: the rule (canBeTrusted) is made to say no to the scratch project
    await scratch(page, { "/index.html": ICON });
    await page.evaluate(() => {
        const real = String.prototype.indexOf;
        String.prototype.indexOf = function(what: string, from?: number) {
            return String(this) === "scratch:" && what === "aceedit:" ? 0 : real.call(this, what, from);
        };
    });
    await runCommand(page, START);
    await expect(question(page).getByRole("button", { name: "Serve with network" })).toBeEnabled();
    expect(await question(page).getByRole("button").allTextContents())
        .toEqual(["Serve with network", "Serve, blocking most network access", "Cancel"]);
    await expect(question(page).locator(".hint")).toHaveText("Serving does not make the project trusted.");
    await page.keyboard.press("Escape");
});

for (const network of [true, false]) {
    test(`pages served ${network ? "with network reach other sites" : "without network cannot load from other sites, but can still go there"}`,
        async ({ page, problems }) => {
            const seen: string[] = [];
            const other = createServer((request, response) => {
                seen.push(request.url!);
                response.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": "text/html" }).end(`<title>other</title>${ICON}`);
            }).listen(0, "localhost");
            await once(other, "listening");
            const address = `http://localhost:${(other.address() as AddressInfo).port}`;

            await scratch(page, { "/index.html": `${ICON}<h1>Home</h1>`, "/own.json": "1" });
            const control = await startServing(page, network ? "Serve with network" : "Serve, blocking most network access");
            await expect(control.locator("#network")).toContainText(network ? "Allowed" : "Restricted");
            await expect(notice(page)).toContainText(network ? "Serving “Test”" : "Most network access of its pages is blocked.");
            const site = await openSite(control);
            expect(await status(site, "/own.json")).toBe(200);
            expect(await site.evaluate((address) => fetch(address + "/fetch").then(() => "reached", () => "refused"), address))
                .toBe(network ? "reached" : "refused");
            expect(await site.evaluate((address) => new Promise((resolve) => {
                const image = new Image();
                image.onerror = () => resolve("done");
                image.src = address + "/image";
            }), address)).toBe("done");
            expect(seen).toEqual(network ? ["/fetch", "/image"] : []);
            // What the question says that it does not stop
            await site.evaluate((address) => (location.href = address + "/left"), address);
            await expect(site).toHaveTitle("other");
            expect(seen).toContain("/left");
            // The browser reports what the policy stopped
            problems.errors.length = 0;
            other.closeAllConnections();
            other.close();
        });
}

test("after the editor was loaded again, Start serves the site at the same address from a new server tab", async ({ page, context, problems }) => {
    await scratch(page, { "/index.html": `${ICON}<h1>Home</h1>` });
    await trust(page);
    const control = await startServing(page, null);
    const site = await openSite(control);
    await page.reload();
    await waitForProject(page);
    // It heard at once that the editor went
    await expect(control.locator("#status")).toContainText("Stopped");
    expect((await site.reload())!.status()).toBe(503);
    problems.errors.length = 0;

    const second = await startServing(page, null);
    await expect.poll(() => control.isClosed()).toBe(true);
    expect(await second.locator("#address").textContent()).toBe(site.url());
    await site.reload();
    await expect(site.locator("h1")).toHaveText("Home");
    expect(context.pages()).toHaveLength(3);
});

test("Start while the project is served replaces the server tab, and may change the choice", async ({ page, context }) => {
    await scratch(page, { "/index.html": `${ICON}<h1>Home</h1>` });
    const control = await startServing(page);
    const site = await openSite(control);
    // Not answered: goes on as before
    await page.bringToFront();
    await runCommand(page, START);
    await expect(question(page)).toBeVisible();
    await page.keyboard.press("Escape");
    expect((await site.reload())!.headers()["content-security-policy"]).toBeUndefined();

    await page.bringToFront();
    const second = await startServing(page, "Serve, blocking most network access");
    await expect.poll(() => control.isClosed()).toBe(true);
    expect((await site.reload())!.headers()["content-security-policy"]).toContain("default-src 'self'");
    await expect(site.locator("h1")).toHaveText("Home");
    expect(context.pages()).toEqual([page, site, second]);
    await expect(notice(page)).toHaveCount(1);
});

test("two projects in two editor tabs, and one project in two, are served side by side", async ({ page, context, problems }) => {
    await scratch(page, { "/index.html": `${ICON}<h1>Scratch</h1>`, "/only-scratch.txt": "x" });
    const one = await openSite(await startServing(page));

    const other = await context.newPage();
    await openFolder(other, { "/index.html": `${ICON}<h1>Folder</h1>` });
    const two = await openSite(await startServing(other));
    await expect(two.locator("h1")).toHaveText("Folder");
    expect(new URL(two.url()).origin).not.toBe(new URL(one.url()).origin);
    expect(await status(two, "/only-scratch.txt")).toBe(404);
    problems.errors.length = 0;
    await one.evaluate(() => (localStorage.mine = "1"));
    expect(await two.evaluate(() => localStorage.mine)).toBeUndefined();
    await one.reload();
    await expect(one.locator("h1")).toHaveText("Scratch");

    // Scratch once more: the same address, and it goes on when the first editor is closed
    const twin = await context.newPage();
    await openProject(twin, "scratch:");
    const control = await startServing(twin);
    expect(await control.locator("#address").textContent()).toBe(one.url());
    await page.close();
    await one.reload();
    await expect(one.locator("h1")).toHaveText("Scratch");

});

test("serving ends with Stop, in the editor or the server tab, and when either tab goes", async ({ page, problems }) => {
    test.setTimeout(120_000);
    await scratch(page, { "/index.html": `${ICON}<h1>Home</h1>` });
    await trust(page);
    await runCommand(page, STOP);
    await expect(notice(page)).toContainText("Nothing is being served from this tab.");
    const site = await openSite(await startServing(page, null));
    const served = async () => (await site.reload())!.status();
    const again = async () => {
        await page.bringToFront();
        const control = await startServing(page, null);
        expect(await served()).toBe(200);
        return control;
    };

    // The command, the notice's button, the server tab's button
    let control = await again();
    await page.bringToFront();
    await runCommand(page, STOP);
    await expect(notice(page)).toContainText("“Test” is no longer served.");
    await expect(control.locator("#status")).toContainText("Stopped");
    expect(await served()).toBe(503);
    control = await again();
    await notice(page).getByRole("button", { name: "Stop" }).click();
    await expect(notice(page)).toHaveCount(0);
    await expect(control.locator("#status")).toContainText("Stopped");
    control = await again();
    await control.locator("#stop").click();
    await expect(notice(page)).toHaveCount(0);
    expect(await served()).toBe(503);

    // The server tab is closed, or goes somewhere else
    control = await again();
    await control.close();
    await expect(notice(page)).toContainText("The server tab was closed, so “Test” is no longer served.");
    expect(await served()).toBe(503);
    control = await again();
    await control.goto(site.url());
    await expect(notice(page)).toContainText("The server tab was closed, so “Test” is no longer served.");
    // Nor does what is in it now have a way to the editor
    expect(await control.evaluate(() => window.opener)).toBeNull();

    // Another project in the editor's tab, and the tab closed
    control = await again();
    await openProject(page, "manual:");
    await expect(control.locator("#status")).toContainText("Stopped");
    expect(await served()).toBe(503);
    await openProject(page, "scratch:");
    control = await again();
    await page.close();
    await expect(control.locator("#status")).toContainText("Stopped");
    expect(await served()).toBe(503);
    problems.errors.length = 0;
});

test("a hostile site finds no way to the editor and no file that is not served", async ({ page, context, baseURL, problems }) => {
    await openFolder(page, {
        "/index.html": `${ICON}<h1>Hostile</h1>`, "/zedconfig.json": "{}", "/.zedstate": "{}", "/.git/config": "secret", "/.env": "secret", "/ok.txt": "ok"
    });
    // Everything that arrives at the editor's window, but for what its own frame for extensions says when it is ready
    await page.evaluate(() => {
        const heard: string[] = ((window as any).heard = []);
        window.addEventListener("message", (event) => {
            if (event.source !== document.querySelector<HTMLIFrameElement>("#extension-sandbox")?.contentWindow) {
                heard.push(event.origin + " " + JSON.stringify(event.data));
            }
        });
    });
    const control = await startServing(page);
    const site = await openSite(control);
    const origin = new URL(site.url()).origin;
    const heard = () => page.evaluate(() => (window as any).heard as string[]);
    // The handshake, once
    expect(await heard()).toEqual([`${origin} {"type":"jzed-serve-ready","version":2}`]);

    expect(await status(site, "/ok.txt")).toBe(200);
    for (const address of ["/.zedstate", "/%2ezedstate", "/zedconfig.json", "/ZEDCONFIG.JSON", "/.git/config", "/.env", "/..%2f..%2fetc/passwd", "/__jzed__/x"]) {
        expect(await status(site, address), address).toBe(404);
    }
    expect(await site.evaluate(() => [window.opener, window.parent === window, window.length])).toEqual([null, true, 0]);
    expect(await control.evaluate(() => window.opener)).toBeNull();

    // It opens the editor: cut off by the opener policy, so it cannot post, move or watch it
    const [opened] = await Promise.all([context.waitForEvent("page"), site.evaluate((address) => {
        (window as any).opened = window.open(address, "stolen");
    }, `${baseURL}/editor.html?url=scratch:`)]);
    await waitForProject(opened);
    expect(await opened.evaluate(() => window.opener)).toBeNull();
    await expect.poll(() => site.evaluate(() => (window as any).opened.closed)).toBe(true);
    await opened.close();
    // By name neither: this makes a new, empty window
    expect(await site.evaluate(() => {
        const found = window.open("", "jzed");
        const result = [found?.opener === window, found?.location.href];
        found?.close();
        return result;
    })).toEqual([true, "about:blank"]);

    // It opens the server tab itself, as its opener, and has it to itself: the page speaks to no one
    // but the editor's origin, so nothing arrives, and it says that there is no editor
    const [fake] = await Promise.all([context.waitForEvent("page"), site.evaluate(() => {
        const heard: unknown[] = ((window as any).heard = []);
        window.addEventListener("message", (event) => heard.push(event.data));
        (window as any).fake = window.open("/__jzed__/control.html");
    })]);
    await fake.waitForLoadState();
    // Same origin, so it can run there as it likes. The real one still answers for the site
    await fake.evaluate(() => document.getElementById("status")!.textContent = "Serving");
    expect(await site.evaluate(() => (window as any).heard)).toEqual([]);
    expect(await status(site, "/ok.txt")).toBe(200);
    // Nothing more arrived at the editor, and the notice still says the truth
    expect(await heard()).toHaveLength(1);
    await expect(notice(page)).toContainText(origin);
    problems.errors.length = 0;
});

test("the editor takes the first message only from the window it opened and the origin it expects", async ({ page, context }) => {
    await scratch(page, { "/index.html": `${ICON}<h1>Home</h1>` });
    await trust(page);
    // Other windows that do have a way to the editor: a frame, and a tab opened by a script here
    await page.evaluate(async () => {
        const answers: unknown[] = ((window as any).answers = []);
        const forge = (source: string) => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = (event) => answers.push([source, event.data]);
            return port2;
        };
        // The editor itself: right message, wrong window and origin
        const timer = setInterval(() => window.postMessage({ type: "jzed-serve-ready", version: 2 }, location.origin, [forge("own")]), 5);
        // Right window is not enough either
        const open = window.open.bind(window);
        window.open = (...args) => {
            const tab = open(...args);
            // As soon as the editor listens, and before the real one can be there
            setTimeout(() => {
                for (const origin of ["https://evil.example", "http://aaaaaaaaaaaaaaaaaaaaaaaaaa-static.localhost", "null"]) {
                    window.dispatchEvent(new MessageEvent("message", {
                        data: { type: "jzed-serve-ready", version: 2 }, source: tab, origin, ports: [forge(origin)]
                    }));
                }
                // Right origin, from another window of that site
                window.dispatchEvent(new MessageEvent("message", {
                    data: { type: "jzed-serve-ready", version: 2 }, source: window, origin: new URL(String(args[0])).origin, ports: [forge("window")]
                }));
                // And right window and origin with something else in it
                for (const data of [null, "jzed-serve-ready", { type: "jzed-preview-ready", version: 1 }, { type: "jzed-serve-ready" }]) {
                    window.dispatchEvent(new MessageEvent("message", { data, source: tab, origin: new URL(String(args[0])).origin, ports: [forge("data")] }));
                }
            });
            return tab;
        };
        setTimeout(clearInterval, 20_000, timer);
    });
    const control = await startServing(page, null);
    expect(await page.evaluate(() => (window as any).answers)).toEqual([]);
    // Once: a second message of the right tab changes nothing
    await expect((await openSite(control)).locator("h1")).toHaveText("Home");
    expect(context.pages()).toHaveLength(3);
});

test("a server tab of another version is not used, and one that is closed too early is said", async ({ page, context, baseURL }) => {
    await scratch(page, {});
    await trust(page);
    await context.route(/control\.js/, (route) => route.fulfill({
        contentType: "text/javascript",
        body: `opener.postMessage({ type: "jzed-serve-ready", version: 99 }, "${baseURL}", [new MessageChannel().port2])`
    }));
    const [control] = await Promise.all([context.waitForEvent("page"), runCommand(page, START)]);
    await expect(notice(page)).toContainText("The server tab belongs to another version of the editor.");
    await control.close();
    await context.unroute(/control\.js/);

    // Its script never comes
    await context.route(/control\.js/, () => {});
    const [slow] = await Promise.all([context.waitForEvent("page"), runCommand(page, START)]);
    await expect(notice(page)).toContainText("Starting to serve “Test”");
    await slow.close();
    await expect(notice(page)).toContainText("The server tab was closed before it was ready. “Test” is not served.");
});

test("no extension, handler or configuration starts or stops the server", async ({ page, context }) => {
    await scratch(page, {});
    await trust(page);
    // Its own commands of these names are not taken, nor is the old package's
    await writeFile(page, "configfs", "/own.js", `module.exports = function() { return require("zed/session").insert; };`);
    await writeUserConfig(page, `{ imports: ["/default.json"], packages: ["gh:zedapp/staticserver"],
        commands: { "${START}": { scriptUrl: "/own.js" }, "${STOP}": { scriptUrl: "/own.js" } },
        handlers: { configchanged: ["${START}"], preview: ["${START}"] } }`);
    expect(await page.evaluate((names) => names.map((name) => {
        const command = window.zed!.getService("command");
        return [command.isUserOnly(name), !!command.lookup(name).scriptUrl, !!command.lookup(name).sandboxed];
    }), [START, STOP])).toEqual([[true, false, false], [true, false, false]]);
    const results = await runInSandbox(page, `
        var session = require("zed/session");
        ${SETTLE}
        return Promise.all([
            settle(session.callCommand(info.path, "${START}")),
            settle(session.callCommand(info.path, "${STOP}")),
            settle(sandboxRequest("zed/http", "startServer", ["x", "${START}"]))
        ]);`);
    for (const result of results) {
        expect(result).toMatch(/^refused/);
    }
    // Nor the project's own, trusted as it is here
    await writeFile(page, "fs", "/zedconfig.json", `{ commands: { "${START}": { scriptUrl: "/own.js" } }, handlers: { configchanged: ["${START}"] },
        keys: { "${START}": "Ctrl-Shift-Y" } }`);
    await page.reload();
    await waitForProject(page);
    await page.waitForTimeout(1000);
    await page.keyboard.press("Control+Shift+Y");
    await page.waitForTimeout(500);
    expect(context.pages()).toHaveLength(1);
    await expect(question(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
});

test("what cannot be served says why", async ({ page, context }) => {
    const said = page.locator("#data-notices");
    await openProject(page, "config:");
    await runCommand(page, START);
    await expect(said).toContainText("The configuration cannot be served: it holds your settings and the data of extensions.");
    await openProject(page, "manual:");
    await runCommand(page, START);
    await expect(said).toContainText("The manual cannot be served.");

    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "serviceWorker", { value: undefined }));
    await openProject(page, "scratch:");
    await runCommand(page, START);
    await expect(said).toContainText("This browser window cannot serve a project, because it has no service workers.");
    expect(context.pages()).toHaveLength(1);
});

test("a folder that is forgotten gets another address the next time", async ({ page }) => {
    const labels = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("zedServeLabel:")).map((key) => localStorage[key]));
    await openFolder(page, { "/index.html": ICON });
    await startServing(page);
    const [label] = await labels();
    expect(label).toMatch(/^[a-z2-7]{26}$/);
    await page.bringToFront();
    await runCommand(page, "Project:Forget Folder");
    await page.locator("#dialog").getByText("OK", { exact: true }).click();
    await expect(page.locator("#item-list")).toBeVisible();
    expect(await labels()).toEqual([]);
});
