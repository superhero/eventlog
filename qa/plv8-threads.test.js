import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cells, cpuCount, cpusAllowed, expectedTasks, memoryAllows, parseKeyValues, parseSmapsRollup, parseStatus, summarizeRepetition } from './plv8-threads.js';

test('give the tasks of a plv8 process for a CPU count', () =>
{
  assert.deepEqual([1, 2, 4, 16, 17, 64].map(expectedTasks), [2, 2, 4, 16, 17, 17]);
});

test('count the CPUs of a list', () =>
{
  assert.equal(cpuCount('0-3'), 4);
  assert.equal(cpuCount('0-15\n'), 16);
  assert.equal(cpuCount('0,2,4-5'), 4);
  assert.throws(() => cpuCount('x'));
  assert.equal(cpusAllowed('Name:\tpostgres\nCpus_allowed_list:\t4,12\nMems:\t1\n'), '4,12');
});

test('parse the status, the rollup and the cgroup files', () =>
{
  assert.deepEqual(parseStatus('Name:\tpostgres\nThreads:\t16\nVmRSS:\t  20480 kB\nRssAnon:\t   4096 kB\nRssFile:\t 8192 kB\nRssShmem:\t 8192 kB\nVmSize:\t 1 kB\n'),
    { Threads: 16, VmRSS: 20480, RssAnon: 4096, RssFile: 8192, RssShmem: 8192 });
  assert.deepEqual(parseSmapsRollup('00400000-7ff [rollup]\nRss:  100 kB\nPss:   60 kB\nPss_Anon:  40 kB\nPss_File: 10 kB\nPss_Shmem: 10 kB\n'),
    { Rss: 100, Pss: 60, Pss_Anon: 40, Pss_File: 10, Pss_Shmem: 10 });
  assert.deepEqual(parseSmapsRollup(null), {});
  assert.deepEqual(parseKeyValues('anon 100\nfile 200\nlow 0\n'), { anon: 100, file: 200, low: 0 });
});

const process = (tasks, anon, idle = true) => ({ tasks, idle, status: { RssAnon: anon, VmRSS: anon, RssShmem: 0, RssFile: 0 }, rollup: { Pss_Anon: anon, Pss: anon } });

test('summarize a repetition, and apply rules R1 and R2', () =>
{
  const valid = summarizeRepetition([1, 2], { 1: process(1, 100), 2: process(1, 100) }, { 1: process(16, 3100), 2: process(16, 4100) }, { 1: process(16, 3100), 2: process(16, 4100) });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.tasks_after, { min: 16, max: 16, median: 16 });
  assert.deepEqual(valid.rss_anon_change_kib, { min: 3000, max: 4000, median: 3500 });
  const busy = summarizeRepetition([1], { 1: process(1, 100) }, { 1: process(16, 200, false) }, { 1: process(16, 200) });
  assert.equal(busy.valid, false);
  assert.match(busy.problems[0], /R1/u);
  const moved = summarizeRepetition([1], { 1: process(1, 100) }, { 1: process(16, 200) }, { 1: process(15, 200) });
  assert.match(moved.problems[0], /R2/u);
  const gone = summarizeRepetition([1], { 1: process(1, 100) }, {}, {});
  assert.match(gone.problems[0], /R1: process 1 is not in each read/u);
});

test('apply rule R5 for 100 connections', () =>
{
  assert.equal(memoryAllows({ available_kib: 4_000_000, rss_anon_median_kib: 5000, connections: 100, memory_gib: 2 }).allowed, true);
  assert.match(memoryAllows({ available_kib: 900_000, rss_anon_median_kib: 5000, connections: 100, memory_gib: 2 }).reason, /below 2 x 500000/u);
  assert.match(memoryAllows({ available_kib: 40_000_000, rss_anon_median_kib: 15000, connections: 100, memory_gib: 2 }).reason, /above half of 2 GiB/u);
  assert.equal(memoryAllows({ available_kib: NaN, rss_anon_median_kib: 5000, connections: 100, memory_gib: 2 }).allowed, false);
});

test('list the cells of the step', () =>
{
  assert.equal(cells.length, 10);
  assert.deepEqual(cells.at(-1), { state: 'flag', connections: 10 });
  assert.ok(cells.findIndex(cell => cell.state === 'write' && cell.connections === 10) < cells.findIndex(cell => cell.connections === 100));
});
