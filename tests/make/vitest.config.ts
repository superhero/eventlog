import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { quickpickle } from 'quickpickle';

// The plan of each make target (RFC 0059, layer 1). quickpickle turns each scenario into a
// Vitest test, as in tests/sdk. make -n runs no command of a target, so no database is needed.
export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  plugins: [quickpickle({ stepTimeout: 60_000 })],
  test: {
    include: ['tests/make/make.feature'],
    setupFiles: ['tests/make/make.steps.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 120_000,
  },
});
