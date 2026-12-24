import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { loginStatements } from './logins.js';

const root = resolve(import.meta.dirname, '../..');

// Starts the database from build/init, as check-sdk does, and creates the logins of the
// tests. It returns the URI of the setup administrator, a superuser.
export async function startDatabase(): Promise<{ uri: string; stop: () => Promise<void> }>
{
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(process.env.QA_POSTGRES_IMAGE || 'eventlog-qa-postgres:local')
    .withResourcesQuota({ memory: 1, cpu: 0.5 })
    .withLabels({ 'eventlog.qa.run': process.env.QA_RUN_ID || 'ci' })
    .withDatabase('eventlog').withUsername('eventlog_admin').withPassword('qa-only')
    .withStartupTimeout(120_000)
    .withCopyDirectoriesToContainer([{ source: resolve(root, 'build/init'), target: '/qa/init' }])
    .start();
  try
  {
    for (const file of readdirSync(resolve(root, 'build/init')).filter(name => name.endsWith('.sql')).sort())
    {
      const result = await container.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'eventlog_admin', '-d', 'eventlog', '-f', `/qa/init/${file}`]);
      if (result.exitCode) throw new Error(`build/init/${file}: SQL execution failed\n${result.output}`);
    }
    const owner = new pg.Client({ connectionString: container.getConnectionUri() });
    await owner.connect();
    try
    {
      for (const statement of loginStatements()) await owner.query(statement);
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
  return { uri: container.getConnectionUri(), stop: async () => void await container.stop() };
}
