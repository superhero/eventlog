import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import pg from 'pg';
import * as sdk from '../../../src/sdk/index.js';
import { createPortal } from '../../../src/portal/server/main.js';
import { startDatabase } from '../database.js';

// A database with a few events, and a portal server on it. The tests read the URL of the
// portal from PORTAL_URL.
export default async function setup(): Promise<() => Promise<void>>
{
  const database = await startDatabase();
  const uri = new URL(database.uri);
  const operator = new pg.Client({ host: uri.hostname, port: Number(uri.port), database: 'eventlog', user: 'portal_operator', password: 'qa-only' });
  await operator.connect();
  try
  {
    await sdk.registerContract(operator, { aggregate: 'parcel', event: 'shipped', schema: { type: 'object' } });
    for (const root of ['P-1', 'P-2', 'P-3']) await sdk.logInsertWithRetry(operator, { aggregate: 'parcel', root, event: 'shipped', version: '1.0', eventBody: { root, carrier: 'post' } });
    // An unconfirmed dead letter (RFC 0057): a consumer of a NO_RECOVERY group gets work and
    // its connection closes. The next publication in the group finds the closure.
    await sdk.registerContract(operator, { aggregate: 'refund', event: 'requested', schema: { type: 'object' } });
    await sdk.registerSubscription(operator, { consumerGroupName: 'refunds', aggregate: 'refund', event: 'requested', version: '1.0', recoveryMode: 'NO_RECOVERY' });
    const consumer = new pg.Client({ host: uri.hostname, port: Number(uri.port), database: 'eventlog', user: 'portal_operator', password: 'qa-only' });
    await consumer.connect();
    await sdk.connectionsIdentify(consumer);
    const [{ pid }] = (await consumer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid;')).rows as [{ pid: number }];
    await sdk.consumersRegisterWithRetry(consumer, 'refunds');
    await sdk.logInsertAndQueueWithRetry(operator, { aggregate: 'refund', root: 'R-1', event: 'requested', version: '1.0', eventBody: {} });
    await consumer.end();
    while ((await operator.query('SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;', [pid])).rowCount) await new Promise(done => setTimeout(done, 25));
    await sdk.logInsertAndQueueWithRetry(operator, { aggregate: 'refund', root: 'R-2', event: 'requested', version: '1.0', eventBody: {} });
  }
  finally
  {
    await operator.end();
  }
  const portal = createPortal({ host: '127.0.0.1', port: 0, databaseHost: uri.hostname, databasePort: Number(uri.port), loginsDatabase: 'postgres', eventDatabase: 'eventlog', insecureCookie: false, ssl: false, webRoot: resolve(import.meta.dirname, '../../../build/portal/web') });
  await new Promise<void>(done => portal.server.listen(0, '127.0.0.1', done));
  process.env.PORTAL_URL = `http://localhost:${(portal.server.address() as AddressInfo).port}`;
  return async () =>
  {
    await new Promise(done => portal.server.close(done));
    await portal.sessions.closeAll();
    await database.stop();
  };
}
