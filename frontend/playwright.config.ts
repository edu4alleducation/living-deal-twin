import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3000";
const port = new URL(baseURL).port || "3000";
const serverCommand = process.env.PLAYWRIGHT_SERVER_COMMAND ?? `npm run start -- --hostname 127.0.0.1 --port ${port}`;

const serverEnv = {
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
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: serverEnv,
  },
});
