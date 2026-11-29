import { defineConfig, devices } from "@playwright/test";

// Exercise the real production server in backend mode, without a live account.
export default defineConfig({
  testDir: "./tests/auth",
  workers: 1,
  fullyParallel: false,
  use: {
    baseURL: "http://127.0.0.1:3108",
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1 --port 3108",
    url: "http://127.0.0.1:3108/sign-in",
    timeout: 120_000,
    env: {
      PRODUCT_API_MODE: "backend",
      API_BASE_URL: "http://127.0.0.1:4319",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
