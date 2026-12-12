import { defineConfig, devices } from "@playwright/test";

const PORT = 4317;

// Smoke tests against the production build served by workerd. The API is
// stubbed in the browser (tests/e2e/fixtures.ts), so no secrets are needed.
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          args: [
            "--autoplay-policy=no-user-gesture-required",
            // No WebGL, so no 3D device: CI runners have no GPU, and drawing
            // it in software starved the page (a click took 7 s, the loop's
            // 20 ms timer stalled). These tests are about playback; the
            // sliders and transport are plain DOM and work without it.
            "--disable-3d-apis",
          ],
        },
      },
    },
    // Safari's and Firefox's engines, on request (BROWSERS=all): CI runs
    // Chromium only.
    ...(process.env.BROWSERS === "all"
      ? [
          {
            name: "webkit",
            use: { ...devices["Desktop Safari"] },
          },
          {
            name: "firefox",
            use: {
              ...devices["Desktop Firefox"],
              launchOptions: {
                firefoxUserPrefs: {
                  "media.autoplay.default": 0,
                  "webgl.disabled": true,
                },
              },
            },
          },
        ]
      : []),
  ],
  webServer: {
    command: `pnpm build && pnpm exec vite preview --port ${PORT} --strictPort`,
    port: PORT,
    timeout: 240_000,
    reuseExistingServer: !process.env.CI,
  },
});
