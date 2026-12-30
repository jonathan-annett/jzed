/** Helpers for serving a project from the real editor, as a user does it */
import type { Page } from "@playwright/test";
import { expect, runCommand } from "./fixtures";

export type Choice = "Serve with network" | "Serve, blocking most network access" | "Cancel";

export const START = "Tools:Static Server:Start";
export const STOP = "Tools:Static Server:Stop";

export const question = (page: Page) => page.getByRole("dialog", { name: "Serve a project you have not trusted?" });
/** The notice of the static server */
export const notice = (page: Page) => page.locator("#data-notices > div[data-key='static-server']");

/** Trusts the open project, without the question and the reload */
export function trust(page: Page) {
    return page.evaluate(() => {
        const url = new URLSearchParams(location.search).get("url")!;
        localStorage.setItem("zedTrustedProjects", JSON.stringify({ ...JSON.parse(localStorage.getItem("zedTrustedProjects") ?? "{}"), [url]: true }));
    });
}

/** Runs Start, answers the question if the project is not trusted, and returns the server tab once it serves */
export async function startServing(page: Page, choice: Choice | null = "Serve with network"): Promise<Page> {
    const opened = page.context().waitForEvent("page");
    await runCommand(page, START);
    if (choice) {
        await question(page).getByRole("button", { name: choice }).click();
    }
    const control = await opened;
    await expect(control.locator("#status")).toHaveText("Serving");
    return control;
}

/** Presses "Open site" */
export async function openSite(control: Page): Promise<Page> {
    const [site] = await Promise.all([control.context().waitForEvent("page"), control.locator("#open").click()]);
    await site.waitForLoadState();
    return site;
}

export const status = (page: Page, address: string) =>
    page.evaluate((address) => fetch(address).then((response) => response.status), address);
