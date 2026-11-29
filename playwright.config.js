import { defineConfig, devices } from "@playwright/test";

const testPort = process.env.PLAYWRIGHT_PORT || "5837";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.js",
  timeout: 60000,
  workers: 1,
  globalTeardown: "./tools/test-teardown.mjs",
  webServer: {
    command: `LOCAL_MODE=1 DISK_RESERVE_GB=0 RECORDINGS_DIR=.test-recordings PUBLIC_APP_URL=http://127.0.0.1:${testPort} npm run start -- --port ${testPort}`,
    url: `http://127.0.0.1:${testPort}/`,
    reuseExistingServer: false,
    timeout: 120000,
  },
  use: {
    baseURL: `http://127.0.0.1:${testPort}/`,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          args: [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
          ],
        },
      },
    },
    // The extension and its editor run only in Chrome; Firefox and Safari test the web app.
    { name: "firefox", use: { ...devices["Desktop Firefox"] }, testIgnore: [/extension-.*\.spec\.js/, /editor\.spec\.js/] },
    { name: "webkit", use: { ...devices["Desktop Safari"] }, testIgnore: [/extension-.*\.spec\.js/, /editor\.spec\.js/] },
  ],
});
