import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { quickpickle } from 'quickpickle';

// The feature files of the server part of the portal (RFC 0051). Each scenario starts its own
// portal server on one disposable database.
export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  plugins: [quickpickle({ stepTimeout: 30_000 })],
  test: {
    include: ['tests/portal/*.feature'],
    globalSetup: ['tests/portal/setup.ts'],
    setupFiles: ['tests/portal/world.ts', 'tests/portal/portal.steps.ts', 'tests/portal/config.steps.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
