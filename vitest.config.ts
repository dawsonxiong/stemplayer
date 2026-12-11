import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests for pure code only. Kept apart from vite.config.ts, whose
// Cloudflare plugin would start workerd for every run.
export default defineConfig({
  resolve: {
    alias: { "~": fileURLToPath(new URL("./app", import.meta.url)) },
  },
  test: {
    include: ["app/**/*.test.ts", "worker/**/*.test.ts"],
    environment: "node",
  },
});
