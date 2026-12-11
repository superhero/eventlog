import { defineConfig } from '@playwright/test';

// The browser tests of the portal (RFC 0054). They use the installed Google Chrome, so
// Playwright downloads no browser. The global setup starts a disposable database and a portal
// server, and the tests run one after the other on that state.
export default defineConfig({
  testDir: import.meta.dirname,
  testMatch: '*.spec.ts',
  globalSetup: './setup.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: '../../../build/portal-test-results',
  use: {
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
  },
});
