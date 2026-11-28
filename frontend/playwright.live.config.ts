import { defineConfig, devices } from "@playwright/test";

const webUrl = process.env.PLAYWRIGHT_LIVE_WEB_URL;
const apiUrl = process.env.PLAYWRIGHT_LIVE_API_URL;
const project = process.env.PLAYWRIGHT_LIVE_PROJECT;

if (!webUrl || !apiUrl || !project) {
  throw new Error("Run bash frontend/tests/live/run.sh to start the isolated live browser test.");
}

export default defineConfig({
  testDir: "./tests/live",
  outputDir: "./.artifacts/playwright-live",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: webUrl, ...devices["Desktop Chrome"], actionTimeout: 15_000,
    contextOptions: { reducedMotion: "reduce" },
    launchOptions: { args: ["--enable-unsafe-swiftshader"] },
  },
  webServer: {
    command: `node ./node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port ${new URL(webUrl).port}`,
    cwd: project,
    url: `${webUrl}/sign-in`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      API_BASE_URL: apiUrl,
      NEXT_TELEMETRY_DISABLED: "1",
      PRODUCT_API_MODE: "backend",
      WEB_LOCAL_SIGN_IN: "true",
    },
  },
});
