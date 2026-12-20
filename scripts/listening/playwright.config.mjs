import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "listening.spec.mjs",
  outputDir: "../../.cache/listening-playwright",
  use: { baseURL: "http://127.0.0.1:4393", viewport: { width: 390, height: 844 } },
  webServer: { command: "python3 fixture.py", url: "http://127.0.0.1:4393/" },
});
