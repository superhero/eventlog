import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { GenericContainer, getContainerRuntimeClient } from 'testcontainers';
import { postgresImage } from './environment.js';

// A client on a failed host sends no close (RFC 0028). The consumer runs in its own container,
// and leaves the network without a close. The server must end its process through keepalives,
// so the next assignment releases its work. The probe login sets short keepalives for itself,
// as an implementer can, so the probe takes seconds, not a minute.
const script = `#!/bin/sh
{ printf '%s\\n' "CALL connections_identify (NULL);" "CALL consumers_register_with_retry ('qa-failed-host', NULL);"; sleep 600; } | PGPASSWORD=qa-only psql -X -h postgres -U qa_failed_host -d eventlog > /tmp/psql.log 2>&1
`;

export async function validateFailedHost(client, network, connectionUri)
{
  console.log('Failed host: keepalives end the process of a client that left the network');
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const writer = new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
  let consumer;
  try
  {
    await writer.connect();
    const settings = Object.fromEntries((await writer.query("SELECT\n  name,\n  setting\nFROM\n  pg_catalog.pg_settings\nWHERE\n  name IN ('tcp_keepalives_idle', 'tcp_keepalives_interval', 'tcp_keepalives_count', 'tcp_user_timeout');")).rows.map(row => [row.name, row.setting]));
    assert.deepEqual(settings, { tcp_keepalives_idle: '30', tcp_keepalives_interval: '10', tcp_keepalives_count: '3', tcp_user_timeout: '60000' }, 'a new TCP session gets the database defaults');

    await client.query("CREATE ROLE qa_failed_host LOGIN PASSWORD 'qa-only' IN ROLE writer_log;");
    for (const [name, value] of [['tcp_keepalives_idle', 1], ['tcp_keepalives_interval', 1], ['tcp_keepalives_count', 2], ['tcp_user_timeout', 3000]]) await client.query(`ALTER ROLE qa_failed_host SET ${name} = ${value};`);
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-failed-host\",\"event\":\"created\",\"schema\":{}}'::JSONB);");
    await client.query("CALL log_insert ('system consumer coordination', 'qa-failed-host', 'consumer group subscription registered', '1.0', '{\"consumer_group_name\":\"qa-failed-host\",\"aggregate\":\"qa-failed-host\",\"event\":\"created\",\"version\":\"1.0\"}'::JSONB);");

    consumer = await new GenericContainer(postgresImage())
      .withNetwork(network).withEntrypoint(['sleep']).withCommand(['infinity'])
      .withCopyContentToContainer([{ content: script, target: '/qa/consumer.sh' }])
      .start();
    await consumer.exec(['sh', '-c', 'nohup sh /qa/consumer.sh > /dev/null 2>&1 &']);
    let registered;
    for (let attempt = 0; !registered && attempt < 150; attempt++)
    {
      registered = (await client.query("SELECT\n  c.consumer_id,\n  n.pg_backend_pid\nFROM\n  consumers AS c\n  INNER JOIN connections AS n ON n.connection_id = c.consumer_id\nWHERE\n  c.consumer_group_name = 'qa-failed-host'\n  AND c.consumer_offline IS NULL;")).rows[0];
      if (!registered) await delay(100);
    }
    assert.ok(registered, `the consumer in the client container registers: ${(await consumer.exec(['cat', '/tmp/psql.log'])).output}`);
    const publish = async () => (await writer.query("CALL log_insert_and_queue_with_retry ('qa-failed-host', '1', 'created', '1.0', '{}'::JSONB, NULL);")).rows[0].event_id;
    const owner = async event => (await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-failed-host'\n  AND event_id = $1;", [event])).rows[0]?.consumer_id ?? null;
    const held = await publish();
    assert.equal(await owner(held), registered.consumer_id, 'the consumer holds unconfirmed work');

    const runtime = await getContainerRuntimeClient();
    const left = performance.now();
    await runtime.container.dockerode.getNetwork(network.getId()).disconnect({ Container: consumer.getId(), Force: true });
    const running = async () => (await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [registered.pg_backend_pid])).rowCount > 0;
    while (await running() && performance.now() - left < 30_000) await delay(100);
    const ended = performance.now() - left;
    assert.equal(await running(), false, 'the server ends the process of a client that left the network');
    assert.ok(ended >= 1000, `the process ended through keepalives, not through a close (${ended.toFixed(0)} ms)`);
    console.log(`Failed host: the server process ended ${(ended / 1000).toFixed(1)} s after the client left the network`);

    await publish();
    const closures = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'system connection'\n  AND event = 'connection closed'\n  AND event_body ->> 'connection_id' = $1;", [registered.consumer_id])).rows[0].count;
    assert.equal(closures, 1, 'the next assignment records the closed connection');
    assert.equal(await owner(held), null, 'the next assignment releases the work of the failed client');
  }
  finally
  {
    await writer.end();
    if (consumer) await consumer.stop();
  }
}
