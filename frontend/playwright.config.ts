import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3002";
const port = new URL(baseURL).port || "3002";
const serverCommand = process.env.PLAYWRIGHT_SERVER_COMMAND ?? `npm run start -- --hostname 127.0.0.1 --port ${port}`;

const serverEnv = {
  PRODUCT_API_MODE: process.env.PRODUCT_API_MODE ?? "fixtures",
  NEXT_TELEMETRY_DISABLED: "1",
  ...(process.env.API_BASE_URL ? { API_BASE_URL: process.env.API_BASE_URL } : {}),
  ...(process.env.API_LOCAL_FIXTURE_ACCESS
    ? { API_LOCAL_FIXTURE_ACCESS: process.env.API_LOCAL_FIXTURE_ACCESS }
    : {}),
};

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
  },
  webServer: {
    command: serverCommand,
    url: baseURL,
    reuseExistingServer: Boolean(process.env.PLAYWRIGHT_BASE_URL),
    timeout: 120_000,
    env: serverEnv,
  },
});
