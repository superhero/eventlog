import type { TestProject } from 'vitest/node';
import { startDatabase } from './database.js';

declare module 'vitest'
{
  export interface ProvidedContext
  {
    databaseUri: string;
  }
}

// One disposable database for the run.
export default async function setup(project: TestProject): Promise<() => Promise<void>>
{
  const database = await startDatabase();
  project.provide('databaseUri', database.uri);
  return database.stop;
}
