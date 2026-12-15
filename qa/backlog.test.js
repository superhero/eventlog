import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { between, canonical, compare, parse, readBacklog, DIRECTORIES } from './backlog.js';

const batch = (after, before, count) =>
{
  const out = [];
  for (let i = 0; i < count; i++) out.push(after = between(after, before));
  return out;
};

test('a new position takes the fewest decimals between its neighbors', () =>
{
  assert.equal(between('5'), '6');
  assert.equal(between('4.3'), '5');
  assert.equal(between('1', '3'), '2');
  assert.deepEqual(batch('4', '5', 3), ['4.1', '4.2', '4.3']);
  assert.equal(between('4.3', '5'), '4.4');
  assert.deepEqual(batch('4.1', '4.2', 2), ['4.11', '4.12']);
  assert.equal(between('4.11', '4.12'), '4.111');
  assert.equal(between('4', '4.1'), '4.01');
  assert.equal(between(undefined, '1'), '0.1');
  assert.equal(between('1.19', '1.3'), '1.2');
});

test('a batch past 9 goes one level deeper at each overflow', () =>
{
  const positions = batch('1', '2', 30);
  assert.deepEqual(positions.slice(0, 10), ['1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '1.8', '1.9', '1.91']);
  assert.deepEqual(positions.slice(16, 19), ['1.98', '1.99', '1.991']);
  assert.deepEqual(batch('1.1', '1.2', 10).slice(8), ['1.19', '1.191']);
  assert.equal(between('1.9', '1.91'), '1.901');
  for (let i = 1; i < positions.length; i++) assert.equal(compare(positions[i - 1], positions[i]), -1);
});

test('the comparison is exact, and trailing zeroes are aliases', () =>
{
  assert.equal(compare('1.10', '1.1'), 0);
  assert.equal(canonical('1.10'), '1.1');
  assert.equal(compare('10', '9.99'), 1);
  assert.equal(compare('1.000000000000000000001', '1'), 1);
  assert.throws(() => between('2', '2'));
  assert.throws(() => between('3', '2'));
});

test('a name has positions, then a short title', () =>
{
  assert.deepEqual(parse('2-1.1-inserted-subtask.md'), { positions: ['2', '1.1'], title: 'inserted-subtask' });
  assert.deepEqual(parse('2.1-another-item.md'), { positions: ['2.1'], title: 'another-item' });
  assert.deepEqual(parse('2-1-1-1-deeper-subtask.md'), { positions: ['2', '1', '1', '1'], title: 'deeper-subtask' });
  assert.deepEqual(parse('3-plv8-3-2-5.md'), { positions: ['3'], title: 'plv8-3-2-5' });
  assert.equal(parse('020.010-old-name.md').positions[0], '020.010');
  assert.equal(parse('2-1.md'), undefined);
});

test('the check sorts by number and reports bad names', () =>
{
  const root = mkdtempSync(join(tmpdir(), 'backlog-'));
  for (const directory of DIRECTORIES) mkdirSync(join(root, directory));
  const write = name => writeFileSync(join(root, '2-important', name), '');
  ['10-ten.md', '2-two.md', '2-1-child.md', '2-1-1-grandchild.md', '2-2-second.md', '2.1-between.md', '1-one.md'].forEach(write);
  const { directories, errors } = readBacklog(root);
  assert.deepEqual(errors, []);
  assert.deepEqual(directories[1].items.map(i => i.name), ['1-one.md', '2-two.md', '2-1-child.md', '2-1-1-grandchild.md', '2-2-second.md', '2.1-between.md', '10-ten.md']);
  assert.deepEqual(readBacklog(join(root, 'missing')).errors, [], 'a missing directory has no items');
  ['3-1-orphan.md', '1.10-alias.md', '2.0-zero.md', '01-leading.md'].forEach(write);
  const names = readBacklog(root).errors.join('\n');
  assert.match(names, /3-1-orphan\.md: no parent/u);
  assert.match(names, /1\.10-alias\.md: a position has a leading or trailing zero/u);
  assert.match(names, /2\.0-zero\.md/u);
  assert.match(names, /01-leading\.md/u);
});
