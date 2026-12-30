/** The relay's checks at the door, and what its shipped configuration must never have */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clientVersion, minVersion, originAllowed, REFUSED_VERSION_CODE, REVOKED_CODE, TOO_LARGE_CODE } from "../relay/rules.ts";

describe("who may connect", () => {
    it("is the editor, by its exact origin", () => {
        expect(originAllowed("https://jzed.dev", {})).toBe(true);
        for (const origin of [null, "", "null", "http://jzed.dev", "https://jzed.dev:8443", "https://jzed.dev/", "https://jzed.dev.example", "https://xjzed.dev",
            "https://relay.jzed.dev", "https://sandbox.jzed.net", "https://JZED.dev", "https://jzed.dev, https://jzed.dev", "http://localhost", "http://localhost:4173"]) {
            expect(originAllowed(origin, {}), String(origin)).toBe(false);
        }
    });

    it("can be one local origin in tests, and nothing else, whatever the variable says", () => {
        expect(originAllowed("http://localhost:4173", { TEST_ORIGIN: "http://localhost:4173" })).toBe(true);
        expect(originAllowed("http://localhost:4174", { TEST_ORIGIN: "http://localhost:4173" })).toBe(false);
        for (const origin of ["https://evil.example", "http://localhost.evil.example", "http://evil.localhost:4173", "https://localhost", "null", "*", ""]) {
            expect(originAllowed(origin, { TEST_ORIGIN: origin }), origin).toBe(false);
        }
    });
});

describe("the client's version", () => {
    it("is the first v, and 1 if there is none or it is no whole number", () => {
        const version = (query: string) => clientVersion(new URLSearchParams(query));
        expect(["v=0", "v=1", "v=2", "v=12&v=1", "role=phone&v=3"].map(version)).toEqual([0, 1, 2, 12, 3]);
        expect(["", "v=", "v=-1", "v=1.5", "v=x", "v=0x3", "V=3", "v=+2"].map(version)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    });

    it("must be at least 1; a test can ask for more, never for less", () => {
        expect([undefined, "", "0", "-3", "x", "1", "3"].map((TEST_MIN_VERSION) => minVersion({ TEST_MIN_VERSION }))).toEqual([1, 1, 1, 1, 1, 1, 3]);
    });

    it("has a close code of its own, in the range for applications", () => {
        expect(new Set([REFUSED_VERSION_CODE, REVOKED_CODE, TOO_LARGE_CODE]).size).toBe(3);
        expect(REFUSED_VERSION_CODE).toBeGreaterThanOrEqual(4000);
        expect(REFUSED_VERSION_CODE).toBeLessThan(5000);
    });
});

describe("wrangler.relay.jsonc", () => {
    it("has exactly the script and its rooms: no test variables, no public address, no files, no logs", () => {
        const text = readFileSync("wrangler.relay.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, "");
        expect(JSON.parse(text)).toEqual({
            name: "jzed-relay",
            main: "relay/index.ts",
            compatibility_date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
            workers_dev: false,
            preview_urls: false,
            observability: { enabled: false },
            durable_objects: { bindings: [{ name: "ROOMS", class_name: "RelayRoom" }] },
            migrations: [{ tag: "v1", new_sqlite_classes: ["RelayRoom"] }]
        });
    });
});
