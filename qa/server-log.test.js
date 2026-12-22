import test from 'node:test';
import assert from 'node:assert/strict';
import { crashLines, filterServerLog } from './server-log.js';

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
