import { defineConfig, devices } from "@playwright/test";

const configuredBase = process.env["KIDE_E2E_URL"] ?? "http://127.0.0.1:8080";
const unconfiguredBase = process.env["KIDE_E2E_UNCONFIGURED_URL"] ?? "http://127.0.0.1:8081";
const missingDatabaseBase = process.env["KIDE_E2E_MISSING_DATABASE_URL"] ?? "http://127.0.0.1:8082";
const unreachableDatabaseBase =
  process.env["KIDE_E2E_UNREACHABLE_DATABASE_URL"] ?? "http://127.0.0.1:8083";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env["CI"] ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env["CI"] ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "configured-auth",
      testMatch: [
        "**/configured-auth.spec.ts",
        "**/auth-lifecycle.spec.ts",
        "**/release-journey.spec.ts",
        "**/production-release-journey.spec.ts",
        "**/checkpoint-integrity.spec.ts",
        "**/initial-working-copy-race.spec.ts",
        "**/offline-model-recovery.spec.ts",
        "**/project-switch-integrity.spec.ts",
        "**/team-and-billing.spec.ts",
        "**/organization-selection-integrity.spec.ts",
        "**/invitation-onboarding.spec.ts",
        "**/responsive-cx.spec.ts",
        "**/first-run-ux-acceptance.spec.ts",
        "**/project-creation-examples.spec.ts",
        "**/keyboard-focus-visibility.spec.ts",
      ],
      use: { ...devices["Desktop Chrome"], baseURL: configuredBase },
    },
    {
      name: "unconfigured-auth",
      testMatch: "**/unconfigured-auth.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: unconfiguredBase },
    },
    {
      name: "missing-database-auth",
      testMatch: "**/missing-database-auth.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: missingDatabaseBase },
    },
    {
      name: "unreachable-database-auth",
      testMatch: "**/unreachable-database-auth.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: unreachableDatabaseBase },
    },
    {
      name: "compat-chromium",
      testMatch: "**/browser-smoke.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: configuredBase },
    },
    {
      name: "compat-firefox",
      testMatch: "**/browser-smoke.spec.ts",
      use: { ...devices["Desktop Firefox"], baseURL: configuredBase },
    },
    {
      name: "compat-webkit",
      testMatch: "**/browser-smoke.spec.ts",
      use: { ...devices["Desktop Safari"], baseURL: configuredBase },
    },
  ],
});
