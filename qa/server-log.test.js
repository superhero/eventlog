import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { crashLines, filterServerLog, linesBefore, serverLogBefore } from './server-log.js';

test('the crash filter keeps the signal, the statement and the errors', () =>
{
  const log = [
    '2026-12-11 11:55:09.093 UTC [1] LOG:  database system is ready to accept connections',
    '2026-12-11 11:55:21.088 UTC [1] LOG:  client backend (PID 617) was terminated by signal 7: Bus error',
    '2026-12-11 11:55:21.088 UTC [1] DETAIL:  Failed process was running: SELECT',
    '\t  qa_micro_measure () AS rounds;',
    '2026-12-11 11:55:21.173 UTC [641] FATAL:  the database system is in recovery mode',
  ].join('\n');
  assert.deepEqual(filterServerLog(log, crashLines).split('\n'), [
    '2026-12-11 11:55:21.088 UTC [1] LOG:  client backend (PID 617) was terminated by signal 7: Bus error',
    '2026-12-11 11:55:21.088 UTC [1] DETAIL:  Failed process was running: SELECT',
    '\t  qa_micro_measure () AS rounds;',
    '2026-12-11 11:55:21.173 UTC [641] FATAL:  the database system is in recovery mode',
  ]);
});

test('the crash filter keeps the first frame of an error: its CONTEXT and its STATEMENT', () =>
{
  const log = [
    '2026-12-22 06:33:06.677 UTC [533] ERROR:  canceling statement due to statement timeout',
    '2026-12-22 06:33:06.677 UTC [533] CONTEXT:  PL/pgSQL function schedules_run(text,timestamp with time zone,numeric) line 28 at assignment',
    '2026-12-22 06:33:06.677 UTC [533] STATEMENT:  CALL qa_micro_schedule_run ($1, $2, $3, NULL);',
    '2026-12-22 06:33:07.000 UTC [1] LOG:  checkpoint starting: time',
  ].join('\n');
  assert.deepEqual(filterServerLog(log, crashLines).split('\n'), [
    '2026-12-22 06:33:06.677 UTC [533] ERROR:  canceling statement due to statement timeout',
    '2026-12-22 06:33:06.677 UTC [533] CONTEXT:  PL/pgSQL function schedules_run(text,timestamp with time zone,numeric) line 28 at assignment',
    '2026-12-22 06:33:06.677 UTC [533] STATEMENT:  CALL qa_micro_schedule_run ($1, $2, $3, NULL);',
  ]);
});

test('the filter keeps only the last lines', () =>
{
  assert.equal(filterServerLog('ERROR: a\nERROR: b\nERROR: c', /ERROR/, 2), 'ERROR: b\nERROR: c');
});

test('the lines before the barrier keep only the matching lines', () =>
{
  const warning = '2026-12-13 10:36:38.989 UTC [2392] WARNING:  the pacer step of group qa-pacer-backoff failed: canceling statement due to lock timeout (SQLSTATE 55P03)';
  const log = [
    '2026-12-13 10:36:30.000 UTC [1] LOG:  database system is ready to accept connections',
    warning,
    '2026-12-13 10:37:15.000 UTC [2400] WARNING:  qa barrier 1',
    '2026-12-13 10:37:16.000 UTC [2392] WARNING:  the pacer step of group qa-pacer-backoff failed: later (SQLSTATE 55P03)',
  ].join('\n');
  assert.deepEqual(linesBefore(log, 'qa barrier 1', /WARNING:\s+the pacer step of group qa-pacer-backoff failed: .*\(SQLSTATE 55P03\)/u), [warning]);
  assert.equal(linesBefore(log, 'qa barrier 2', /WARNING/u), null);
});

// A fake container: each call of logs() gives the next stream. A stream emits its chunks after
// the listeners are attached, and then ends, or it stays open when open is true.
const fakeContainer = reads =>
{
  let index = 0;
  const container = { reads: 0 };
  container.logs = async () =>
  {
    const { chunks, open = false } = reads[Math.min(index++, reads.length - 1)];
    container.reads++;
    const stream = new EventEmitter();
    stream.destroy = () => stream.removeAllListeners();
    setImmediate(() =>
    {
      for (const chunk of chunks) stream.emit('data', Buffer.from(chunk));
      if (!open) stream.emit('end');
    });
    return stream;
  };
  return container;
};
const pattern = /WARNING:\s+the pacer step/u;
const warning = 'WARNING:  the pacer step of group g failed\n';
const barrier = 'qa barrier 7';

test('a read stops at the barrier in one chunk, and clears its timer', async t =>
{
  // The stream stays open, and the read time is 60 s. The stop must come from the barrier.
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  const container = fakeContainer([{ chunks: [`${warning}WARNING:  ${barrier}\n${warning}`], open: true }]);
  const start = Date.now();
  assert.deepEqual(await serverLogBefore(container, barrier, pattern, { read: 60_000 }), [warning.trim()]);
  assert.ok(Date.now() - start < 1000);
  assert.equal(container.reads, 1);
  // The stop clears the timer of the read, so no timer of 60 s stays.
  assert.equal(cleared.mock.callCount(), 1);
});

test('a read finds the barrier across two chunks', async () =>
{
  // A read that misses the barrier would stop only after the read time of 2 s.
  const container = fakeContainer([{ chunks: [`${warning}WARNING:  qa bar`, `rier 7\n${warning}`], open: true }]);
  const start = Date.now();
  assert.deepEqual(await serverLogBefore(container, barrier, pattern, { read: 2000 }), [warning.trim()]);
  assert.ok(Date.now() - start < 1000);
});

test('a read with no barrier is done again until the barrier comes', async () =>
{
  const container = fakeContainer([{ chunks: [warning] }, { chunks: [warning, `WARNING:  ${barrier}\n`] }]);
  assert.deepEqual(await serverLogBefore(container, barrier, pattern, { pause: 1 }), [warning.trim()]);
  assert.equal(container.reads, 2);
});

test('a log with no barrier fails at the limit', async () =>
{
  const container = fakeContainer([{ chunks: [warning] }]);
  await assert.rejects(serverLogBefore(container, barrier, pattern, { limit: 20, pause: 1 }), /the server log has no line "qa barrier 7" after 20 ms/u);
  assert.ok(container.reads > 1);
});
