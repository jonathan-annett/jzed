/**
 * The shipped configuration as the editor's configuration filesystem shows it.
 * The built site reads it from archives (`scripts/config_archive.ts`), the dev
 * server file by file: both must show exactly the files of `app/config`.
 */
import { readFileSync } from "node:fs";
import { listFiles } from "../scripts/config_archive";
import { test, expect, openPicker, openProject, gotoFile, activeSession, waitForProject, waitForSave } from "./fixtures";
import { writeFile } from "./extension";

const SHIPPED = "app/config";

test("the configuration filesystem holds exactly the shipped files", async ({ page, problems }, testInfo) => {
    const requested: string[] = [];
    page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith("/config/")) {
            requested.push(pathname);
        }
    });
    await openPicker(page);
    // Answering the first-run question saves two preferences, which hides the
    // shipped /user.json: wait for them, then delete the user's copy
    await expect.poll(() => page.evaluate(() => window.zed!.getService("configfs").readFile("/user.json")))
        .toMatch(/persistentTree/);
    const saved = await page.evaluate(async () => {
        const fs = window.zed!.getService("configfs");
        const replaced: string[] = await fs.listReplaced();
        for (const file of replaced) {
            await fs.deleteFile(file);
        }
        return replaced;
    });
    expect(saved).toEqual(["/user.json"]);

    // Its text as a browser decodes it, and its bytes as a binary string
    const source = listFiles(SHIPPED).map((file) => {
        const bytes = readFileSync(SHIPPED + file);
        return { file, text: new TextDecoder().decode(bytes), bytes: bytes.toString("latin1") };
    });
    expect(source.length).toBeGreaterThan(300);
    const differences = await page.evaluate(async (source) => {
        const fs = window.zed!.getService("configfs");
        const found: string[] = [];
        for (const { file, text, bytes } of source) {
            if (await fs.readFile(file) !== text) {
                found.push("text of " + file);
            }
            if (await fs.readFile(file, true) !== bytes) {
                found.push("bytes of " + file);
            }
            if (await fs.getCacheTag(file) !== "unchanged") {
                found.push("version of " + file);
            }
        }
        for (const file of ["/nothing.json", "/default", "/packages/last.update", "/.git"]) {
            for (const call of ["readFile", "getCacheTag"]) {
                const status = await fs[call](file).then(() => "found", (error: unknown) => error);
                if (status !== 404) {
                    found.push(`${call} of ${file}: ${status}`);
                }
            }
        }
        return found;
    }, source);
    expect(differences).toEqual([]);

    const listed = readFileSync(SHIPPED + "/all", "utf8").split("\n").filter(Boolean);
    expect(await page.evaluate(() => window.zed!.getService("configfs").listFiles())).toEqual([...new Set(listed)]);

    // The browser reports the files that were asked for and are not there
    expect(problems.errors.filter((error) => !/404.*\/config\//.test(error))).toEqual([]);
    problems.errors.length = 0;
    // The built site asks for no shipped file by itself, only for what is not
    // one: that is what the archives are for
    if (testInfo.project.name === "dev") {
        expect(requested.length).toBeGreaterThan(source.length);
    } else {
        expect([...new Set(requested)].sort()).toEqual(
            ["/config/.git", "/config/default", "/config/nothing.json", "/config/packages/last.update"]);
    }
});

test("a shipped file is read-only until overridden, and comes back when the override is deleted", async ({ page }) => {
    const file = "/default/preferences.json";
    const shipped = readFileSync(SHIPPED + file, "utf8");
    const tabSize = () => page.evaluate(() => window.zed!.getService("config").getPreference("tabSize"));
    const readOnly = () => page.evaluate(() =>
        !!window.zed!.getService("editor").getActiveEditor().getSession().readOnly);
    const reload = async () => {
        await page.reload();
        await waitForProject(page);
    };

    await openProject(page, "config:");
    await gotoFile(page, file);
    expect((await activeSession(page)).value).toBe(shipped);
    expect(await readOnly()).toBe(true);
    const before = await tabSize();

    const override = shipped.replace(/"tabSize": \d+/, '"tabSize": 7');
    expect(override).not.toBe(shipped);
    await writeFile(page, "configfs", file, override);
    await reload();
    await expect.poll(tabSize).toBe(7);
    await gotoFile(page, file);
    expect((await activeSession(page)).value).toBe(override);

    // Now the user's own: what is typed into it is saved and takes effect
    expect(await readOnly()).toBe(false);
    await page.evaluate(() => {
        const session = window.zed!.getService("editor").getActiveEditor().getSession();
        const row = session.getDocument().getAllLines().findIndex((line: string) => line.includes('"tabSize"'));
        const column = session.getLine(row).indexOf("7");
        session.replace({ start: { row, column }, end: { row, column: column + 1 } }, "3");
    });
    await waitForSave(page);
    await reload();
    await expect.poll(tabSize).toBe(3);

    await page.evaluate((file) => window.zed!.getService("configfs").deleteFile(file), file);
    await reload();
    await expect.poll(tabSize).toBe(before);
    await gotoFile(page, file);
    expect((await activeSession(page)).value).toBe(shipped);
    expect(await readOnly()).toBe(true);
});

// Reading the configuration used to begin only when the application had
// started: the database opened and the archive was parsed with nothing else
// running beside them
for (const target of ["picker", "scratch project"] as const) {
    test(`${target}: the configuration is asked for while the application is still loading`, async ({ page }, testInfo) => {
        const warnings: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "warning") {
                warnings.push(message.text());
            }
        });
        const archives: string[] = [];
        page.on("request", (request) => {
            const { pathname } = new URL(request.url());
            if (/\/assets\/config-.*\.json$/.test(pathname)) {
                archives.push(pathname);
            }
        });
        // Which of the two were asked for before the plugins were all set up
        await page.addInitScript(() => {
            const early: string[] = [];
            const note = (what: string) => {
                if (!performance.getEntriesByName("jzed:plugins-ready").length) {
                    early.push(what);
                }
            };
            const open = indexedDB.open.bind(indexedDB);
            indexedDB.open = (name, version) => {
                if (name === "zed-fs-config") {
                    note("database");
                }
                return open(name, version);
            };
            const fetch = window.fetch.bind(window);
            window.fetch = (input, init) => {
                if (typeof input === "string" && /assets\/config-.*\.json$/.test(input)) {
                    note("archive");
                }
                return fetch(input, init);
            };
            Object.assign(window, { askedEarly: early });
        });

        if (target === "picker") {
            await openPicker(page);
        } else {
            await openProject(page, "scratch:");
        }
        // Chrome reports a preload that nothing used a few seconds after the load
        await page.waitForTimeout(4000);

        const expected = testInfo.project.name === "dev" ? ["database"] : ["archive", "database"];
        const early = await page.evaluate(() => (window as unknown as { askedEarly: string[] }).askedEarly);
        expect([...new Set(early)].sort()).toEqual(expected);
        // Once each, and the second archive not until a script is wanted
        if (testInfo.project.name !== "dev") {
            expect(archives).toHaveLength(1);
        }
        expect(warnings).toEqual([]);
    });
}
