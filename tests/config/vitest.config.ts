import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { quickpickle } from 'quickpickle';

// The config commands of RFC 0058, tested as processes (RFC 0059). The scenarios of apply use
// one disposable database with the logins of the SDK tests. The scenarios of the build settings
// and of the upgrade start a database of their own, from a build of their own.
export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  plugins: [quickpickle({ stepTimeout: 90_000 })],
  test: {
    include: ['tests/config/*.feature'],
    globalSetup: ['tests/sdk/database.ts'],
    setupFiles: ['tests/config/config.steps.ts', 'tests/config/build.steps.ts', 'tests/config/upgrade.steps.ts'],
    environment: 'node',
    pool: 'forks',
    silent: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
