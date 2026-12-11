import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Then, When, type DataTable } from 'quickpickle';
import { readConfig, type Config } from '../../src/portal/server/config.js';
import type { PortalWorld } from './world.js';

// An environment name that has no config file in the root, so only the given variables and the
// defaults apply.
const environment = 'qa-portal-config';

// The outcome of readConfig in each scenario.
const outcomes = new WeakMap<PortalWorld, { config: Config } | { error: Error }>();

function read(world: PortalWorld, variables: Record<string, string>): void
{
  try
  {
    outcomes.set(world, { config: readConfig({ EVENTLOG_ENV: environment, ...variables }) });
  }
  catch (error)
  {
    outcomes.set(world, { error: error as Error });
  }
}

// The configuration from a root with no config file, so the given environment name decides the
// default of pg.sslmode, and no config file of the developer applies.
function readEmptyRoot(world: PortalWorld, variables: Record<string, string>): void
{
  const root = mkdtempSync(join(tmpdir(), 'eventlog-portal-config-'));
  try
  {
    outcomes.set(world, { config: readConfig(variables, root) });
  }
  catch (error)
  {
    outcomes.set(world, { error: error as Error });
  }
  finally
  {
    rmSync(root, { recursive: true, force: true });
  }
}

function config(world: PortalWorld): Config
{
  const outcome = outcomes.get(world);
  assert.ok(outcome, 'the portal did not read its configuration');
  if ('error' in outcome) throw outcome.error;
  return outcome.config;
}

When('the portal reads its configuration with these variables:', (world: PortalWorld, table: DataTable) =>
{
  read(world, Object.fromEntries(table.hashes().map(row => [row.variable, row.value])));
});

When('the portal reads its configuration with no variables', (world: PortalWorld) =>
{
  read(world, {});
});

When('the portal reads its configuration with no environment name', (world: PortalWorld) =>
{
  readEmptyRoot(world, {});
});

When('the portal reads its configuration for the environment {string}', (world: PortalWorld, env: string) =>
{
  readEmptyRoot(world, { EVENTLOG_ENV: env });
});

Then('the configuration connects with TLS', (world: PortalWorld) =>
{
  assert.notEqual(config(world).ssl, false);
});

Then('the configuration connects without TLS', (world: PortalWorld) =>
{
  assert.equal(config(world).ssl, false);
});

Then('the configuration has the database host {string} and port {int}', (world: PortalWorld, host: string, port: number) =>
{
  assert.deepEqual([config(world).databaseHost, config(world).databasePort], [host, port]);
});

Then('the configuration has the event database {string} and the logins database {string}', (world: PortalWorld, eventDatabase: string, loginsDatabase: string) =>
{
  assert.deepEqual([config(world).eventDatabase, config(world).loginsDatabase], [eventDatabase, loginsDatabase]);
});

Then('the configuration has the portal host {string} and port {int}', (world: PortalWorld, host: string, port: number) =>
{
  assert.deepEqual([config(world).host, config(world).port], [host, port]);
});

Then('the configuration sends the cookie without TLS, and connects without TLS', (world: PortalWorld) =>
{
  assert.deepEqual([config(world).insecureCookie, config(world).ssl], [true, false]);
});

Then('the configuration fails with a message that contains {string}', (world: PortalWorld, text: string) =>
{
  const outcome = outcomes.get(world);
  assert.ok(outcome && 'error' in outcome, `the configuration did not fail: ${JSON.stringify(outcome)}`);
  assert.ok(outcome.error.message.includes(text), outcome.error.message);
});
