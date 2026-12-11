import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { quickpickle } from 'quickpickle';

// The targets that start containers (RFC 0059, layer 2). The scenarios run one after the other,
// because each one starts a database or a benchmark. A benchmark run of the smoke profile takes
// a few minutes, so the limits are high.
export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  plugins: [quickpickle({ stepTimeout: 900_000 })],
  test: {
    include: ['tests/make/targets.feature'],
    setupFiles: ['tests/make/targets.steps.ts'],
    environment: 'node',
    pool: 'forks',
    fileParallelism: false,
    silent: false,
    reporters: ['verbose'],
    // No limit for a scenario: each step has its own limit (stepTimeout, and the timer of make).
    testTimeout: 0,
    hookTimeout: 180_000,
  },
});
