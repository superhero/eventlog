import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { quickpickle } from 'quickpickle';
import { defaultEvents, produceMilliseconds, settleMilliseconds, size } from './protocol.ts';

// The time limits come from the size of the largest scenario (CHAOS_EVENTS, default
// defaultEvents in protocol.ts, and 24 items in the others). The step limit is higher than the
// producers and the settle limit together, so the settle error shows. The test limit leaves
// time for the other steps and for the After hook, which stops the processes.
const events = Math.max(size('CHAOS_EVENTS', defaultEvents), 24);
const stepTimeout = produceMilliseconds(events) + settleMilliseconds(events) + 30_000;
const testTimeout = stepTimeout + 60_000;

// The chaos test of RFC 0057, question 8. quickpickle turns each scenario into a Vitest test,
// as in tests/sdk (RFC 0047). The steps start the stand-in processes, which Node.js runs from
// their TypeScript source, with the SDK from dist/. One disposable database serves the run,
// from the global setup of tests/sdk. The scenarios run one after the other, because each one
// kills processes and measures times.
export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  plugins: [quickpickle({ stepTimeout })],
  test: {
    include: ['tests/chaos/*.feature'],
    globalSetup: ['tests/sdk/database.ts'],
    setupFiles: ['tests/chaos/chaos.steps.ts'],
    environment: 'node',
    pool: 'forks',
    fileParallelism: false,
    // The scenarios report their numbers.
    silent: false,
    reporters: ['verbose'],
    testTimeout,
    hookTimeout: 180_000,
  },
});
