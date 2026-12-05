import { defineConfig, devices } from "@playwright/test"

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  reporter: [["list"]],
  use: { baseURL: "http://127.0.0.1:5198", trace: "off", screenshot: "only-on-failure" },
  webServer: { command: "npx vite build && npx vite preview --port 5198 --strictPort --host 127.0.0.1", url: "http://127.0.0.1:5198", reuseExistingServer: true, timeout: 180_000 },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1400, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
})
