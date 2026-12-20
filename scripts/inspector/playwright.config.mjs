import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "inspector.spec.mjs",
  outputDir: "../../.cache/inspector-playwright",
  timeout: 90000,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:4396", viewport: { width: 1280, height: 900 } },
  webServer: {
    command:
      '"$HOME/.cache/stemplayer-sections-eval/structure-v1/venv/bin/python" fixture.py && "$HOME/.cache/stemplayer-sections-eval/structure-v1/venv/bin/python" server.py --port 4396 --folder ../../.cache/inspector-test',
    url: "http://127.0.0.1:4396/",
    timeout: 120000,
  },
});
