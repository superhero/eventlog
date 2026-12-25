import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import { logins } from './logins.js';

declare module 'vitest'
{
  export interface ProvidedContext
  {
    databaseUri: string;
  }
}

const root = resolve(import.meta.dirname, '../..');

// Starts a disposable database from a directory of init files. The caller stops the container.
export async function startDatabase(init: string): Promise<StartedPostgreSqlContainer>
{
  const container = await new PostgreSqlContainer(process.env.QA_POSTGRES_IMAGE || 'eventlog-qa-postgres:local')
    .withResourcesQuota({ memory: 1, cpu: 0.5 })
    .withLabels({ 'eventlog.qa.run': process.env.QA_RUN_ID || 'ci' })
    .withDatabase('eventlog').withUsername('eventlog_admin').withPassword('qa-only')
    .withStartupTimeout(120_000)
    .withCopyDirectoriesToContainer([{ source: init, target: '/qa/init' }])
    .start();
  try
  {
    for (const file of readdirSync(init).filter(name => name.endsWith('.sql')).sort())
    {
      const result = await container.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'eventlog_admin', '-d', 'eventlog', '-f', `/qa/init/${file}`]);
      if (result.exitCode) throw new Error(`${init}/${file}: SQL execution failed\n${result.output}`);
    }
  }
  catch (error)
  {
    await container.stop();
    throw error;
  }
  return container;
}

// Starts the database once for the run, from build/init, as make check-integration does.
export default async function setup(project: TestProject): Promise<() => Promise<void>>
{
  const container = await startDatabase(resolve(root, 'build/init'));
  try
  {
    const owner = new pg.Client({ connectionString: container.getConnectionUri() });
    await owner.connect();
    try
    {
      for (const [login, roles] of Object.entries(logins)) await owner.query(`CREATE ROLE sdk_${login} LOGIN PASSWORD 'qa-only' IN ROLE ${roles.join(', ')}`);
    }
    finally
    {
      await owner.end();
    }
  }
  catch (error)
  {
    await container.stop();
    throw error;
  }
  project.provide('databaseUri', container.getConnectionUri());
  return async () =>
  {
    await container.stop();
  };
}
