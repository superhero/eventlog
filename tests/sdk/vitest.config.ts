import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { quickpickle } from 'quickpickle';

// The feature files are the tests: quickpickle turns each scenario into a Vitest test, and
// the step files define the steps (RFC 0047). One disposable database serves the whole run.
export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  plugins: [quickpickle({ stepTimeout: 30_000 })],
  test: {
    include: ['tests/sdk/*.feature'],
    globalSetup: ['tests/sdk/database.ts'],
    // world.ts defines the parameter type {login}, so it must load before the steps.
    setupFiles: ['tests/sdk/world.ts', 'tests/sdk/log.steps.ts', 'tests/sdk/consumer.steps.ts', 'tests/sdk/consumer-helper.steps.ts', 'tests/sdk/system-events.steps.ts', 'tests/sdk/admin.steps.ts', 'tests/sdk/settings.steps.ts'],
    environment: 'node',
    pool: 'forks',
    // The scenario of the chain of a client reports its cost (src/sdk/serial.ts). false is the
    // default, but this line has an effect. Under an AI agent, Vitest uses its minimal reporter.
    // When the config does not set silent, that reporter hides the output of passed tests.
    silent: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
