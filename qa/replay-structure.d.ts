import type pg from 'pg';

// The types of replay-structure.js, for the TypeScript of the tests.
export function validateStructureReplay(source: pg.Client): Promise<void>;
