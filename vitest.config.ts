import { defineConfig } from "vitest/config";

// Unit tests only; tests/ belongs to Playwright. Kept apart from
// vite.config.ts, whose root is app/.
export default defineConfig({
    test: {
        include: ["unit/**/*.test.ts"],
        environment: "node"
    }
});
