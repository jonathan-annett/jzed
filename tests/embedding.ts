/** Another page that tries to put pages of the editor and its sandbox in frames. */
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page } from "@playwright/test";

/**
 * Opens a page of a third origin with a frame for each address, and expects
 * the browser to refuse every one. The page comes from a real server: Chrome
 * refuses to frame `localhost` from a page that the test only pretends to
 * serve (`context.route`), whatever the headers say.
 */
export async function expectNotEmbeddable(page: Page, addresses: string[]) {
    const server = createServer((_request, response) => {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end(addresses.map((address) => `<iframe src="${address}"></iframe>`).join(""));
    }).listen(0, "localhost");
    await once(server, "listening");
    try {
        await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`);
        await expect.poll(() => page.frames().slice(1).map((frame) => frame.url()))
            .toEqual(addresses.map(() => "chrome-error://chromewebdata/"));
    } finally {
        server.closeAllConnections();
        server.close();
    }
}
