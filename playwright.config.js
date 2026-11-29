import { defineConfig } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const temporaryRoot = resolve(tmpdir());
const testState = mkdtempSync(join(temporaryRoot, "urban-air-tests-"));
process.on("exit", () => {
  if (resolve(testState).startsWith(join(temporaryRoot, "urban-air-tests-"))) {
    try {
      rmSync(testState, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
    } catch {
      // Windows may retain a workerd file lock briefly; the OS can clean up this temp directory.
    }
  }
});

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  use: {
    baseURL: "http://127.0.0.1:5198",
    browserName: "chromium",
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
    trace: "retain-on-failure",
  },
  webServer: {
    command: `npm run dev -- --persist-to "${testState}"`,
    url: "http://127.0.0.1:5198",
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
