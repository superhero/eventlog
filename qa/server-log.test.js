import test from 'node:test';
import assert from 'node:assert/strict';
import { crashLines, filterServerLog, linesBefore } from './server-log.js';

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
