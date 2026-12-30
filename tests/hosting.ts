/** Sharing a folder from jzed, with a second jzed as the guest, for browser tests */
import type { Browser, Page } from "@playwright/test";
import { createHash, webcrypto } from "node:crypto";
import type { RelayStandIn } from "../unit/support/relay_room.ts";
import { Line } from "../unit/support/session_holder.ts";
import { activeSession, expect, runCommand, stubExternal, waitForProject } from "./fixtures";
import { openFolder } from "./local_folder";
import { allowSessions, TestRelay } from "./session_relay";

export const SHARE = "Session:Share This Folder";
export const dialog = (page: Page) => page.locator("dialog");
export const press = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true }).click();
export const sign = (page: Page) => page.locator("#session-status button");
export const value = (page: Page) => activeSession(page).then((session) => session.value);

export const allowHosting = async (page: Page) =>
    expect(await page.evaluate(() => window.zed!.getService("config").setPreference("hostSessions", true))).toBe(true);

/** A page with a folder open, a relay, and the preference on */
export async function ready(page: Page, files: Record<string, string>) {
    const relay = new TestRelay();
    await relay.serve(page.context());
    await openFolder(page, files);
    await allowHosting(page);
    return relay;
}

/** From the open folder to the invitation */
export async function share(page: Page, button = "Share this folder") {
    await runCommand(page, SHARE);
    await press(page, button);
    await expect(page.locator("#digits")).toBeVisible();
}

export const linkOf = (page: Page) => page.locator("#invite-link").inputValue();

/** Another browser, so with nothing in common but the relay */
export async function guestPage(browser: Browser, relay: TestRelay, name?: string) {
    const context = await browser.newContext();
    const external: string[] = [];
    await stubExternal(context, external);
    await relay.serve(context);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    page.on("pageerror", (error) => errors.push(String(error)));
    await allowSessions(page);
    if (name) {
        await page.evaluate((name) => window.zed!.getService("config").setPreference("sessionName", name), name);
    }
    return Object.assign(page, { errors, external });
}

/** The guest pastes the link and reads the code */
export async function askToJoin(guest: Page, link: string) {
    await guest.locator("#item-list a").filter({ hasText: "Join a shared session" }).click();
    await guest.getByLabel("Pairing link").fill(link);
    await guest.keyboard.press("Enter");
    const code = guest.locator("#code");
    await expect(code).toHaveText(/^\d{4}$/);
    return (await code.textContent())!;
}

/** All of it: the guest has the folder open afterwards */
export async function letIn(page: Page, guest: Page) {
    const code = await askToJoin(guest, await linkOf(page));
    await expect(page.locator("#asking")).toContainText("shows four digits");
    await page.locator("#digits").fill(code);
    await page.keyboard.press("Enter");
    await expect(page.locator("#outcome")).toContainText("The other device is in");
    await waitForProject(guest);
    await press(page, "Close");
    await expect(dialog(page)).toHaveCount(0);
}

/** A device that uses a link, shows a code and does no more */
export class PairingClient {
    readonly code = "4321";

    constructor(relay: RelayStandIn, link: string, device: string) {
        const [, room, key] = /\/pair\/([\w-]{22})#([\w-]{43})$/.exec(link)!;
        const line = new Line(relay, room!, "phone", key!);
        line.socket.addEventListener("open", async () => {
            const { publicKey } = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
            const pub = Buffer.from(await webcrypto.subtle.exportKey("raw", publicKey)).toString("base64url");
            await line.json({ t: "hello", pub, commit: createHash("sha256").update(`aceedit-pair:${this.code}:${pub}`).digest("base64url"), device });
        });
    }
}
