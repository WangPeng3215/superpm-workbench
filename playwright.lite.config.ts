import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e-lite",
  outputDir: ".local/validation/playwright-lite",
  fullyParallel: false,
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: "http://127.0.0.1:3013",
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npx tsx scripts/e2e-lite-server.ts",
    url: "http://127.0.0.1:3013/api/health",
    reuseExistingServer: false,
    timeout: 90000,
  },
});
