import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/layout",
  outputDir: "../../generated-artifacts/layout/results",
  reporter: [["list"], ["html", {
    outputFolder: "../../generated-artifacts/layout/report",
    open: "never",
  }]],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4179",
    browserName: "chromium",
    serviceWorkers: "block",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: {
      ignoreDefaultArgs: ["--hide-scrollbars"],
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
        : {}),
      args: ["--disable-features=OverlayScrollbar,OverlayScrollbars"],
    },
  },
  // Only the frontend is started. No API server, database or integrations.
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1",
    env: { PORT: "4179", BASE_PATH: "/", NODE_ENV: "production" },
    url: "http://127.0.0.1:4179",
    reuseExistingServer: false,
  },
});
