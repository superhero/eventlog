import type { Queryable } from './routines.js';
import { query } from './serial.js';

// Reads of the PostgreSQL catalog about the projections (RFC 0054). Each login can read the
// catalog, so these reads need no routine and no permission role. They show the structure of a
// table, never its rows.

// A projection is a table that triggers on the log derive from the events. Each table of the
// public schema, except the log, is a projection. The size of a partitioned table, such as
// aggregates, is the size of all its partitions (RFC 0055).
export interface ProjectionSummary
{
  name: string;
  description: string | null;
  bytes: number;
}

export interface ProjectionColumn
{
  name: string;
  type: string;
  notNull: boolean;
}

export interface ProjectionKey
{
  name: string;
  columns: string[];
}

export interface ProjectionForeignKey extends ProjectionKey
{
  // For example "log (event_id)".
  references: string;
}

export interface ProjectionIndex extends ProjectionKey
{
  method: string;
  unique: boolean;
}

export interface ProjectionConstraint
{
  name: string;
  type: 'primary key' | 'foreign key' | 'check' | 'unique' | 'exclusion';
  definition: string;
}

export type ProjectionAction = 'insert' | 'update' | 'delete';

// A trigger on the log whose function, or a function that it calls, changes the table.
export interface ProjectionTrigger
{
  trigger: string;
  aggregate: string | null;
  // The events of the WHEN clause of the trigger. A trigger that dispatches many events to
  // many functions lists all of its events.
  events: string[];
  actions: ProjectionAction[];
}

export interface Projection extends ProjectionSummary
{
  columns: ProjectionColumn[];
  primaryKey: ProjectionKey | null;
  foreignKeys: ProjectionForeignKey[];
  indexes: ProjectionIndex[];
  constraints: ProjectionConstraint[];
  triggers: ProjectionTrigger[];
}

export interface LogSize
{
  bytes: number;
}

// The partitions come from pg_inherits, because pg_partition_tree keeps a lock on each partition
// until the transaction ends (RFC 0074).
export async function catalogReadProjections(db: Queryable): Promise<ProjectionSummary[]>
{
  const result = await query<{ name: string; description: string | null; bytes: string }>(db, `SELECT c.relname AS name, pg_catalog.obj_description(c.oid, 'pg_class') AS description,
      (WITH RECURSIVE tree (relid) AS (SELECT c.oid UNION ALL SELECT i.inhrelid FROM tree JOIN pg_catalog.pg_inherits AS i ON i.inhparent = tree.relid)
        SELECT COALESCE(pg_catalog.sum(pg_catalog.pg_total_relation_size(tree.relid)), 0) FROM tree) AS bytes
    FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname <> 'log' AND NOT c.relispartition
    ORDER BY c.relname`);
  return result.rows.map(row => ({ name: row.name, description: row.description, bytes: Number(row.bytes) }));
}

// The size of the log with its indexes and TOAST data.
export async function catalogReadLogSize(db: Queryable): Promise<LogSize>
{
  const result = await query<{ bytes: string }>(db, 'SELECT pg_catalog.pg_total_relation_size(\'public.log\'::pg_catalog.regclass) AS bytes');
  return { bytes: Number(result.rows[0]?.bytes ?? 0) };
}

const constraintTypes: Record<string, ProjectionConstraint['type']> = { p: 'primary key', f: 'foreign key', c: 'check', u: 'unique', x: 'exclusion' };

// It returns null when the public schema has no projection with the name.
export async function catalogReadProjection(db: Queryable, name: string): Promise<Projection | null>
{
  const [summary] = (await catalogReadProjections(db)).filter(projection => projection.name === name);
  if (!summary) return null;
  const table = `public.${quoteIdentifier(name)}`;
  const columns = await query<{ name: string; type: string; not_null: boolean }>(db, `SELECT a.attname AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null
    FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = $1::pg_catalog.regclass AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum`, [table]);
  // The columns of a key keep the order of the key.
  const constraints = await query<{ name: string; type: string; columns: string[]; definition: string; referenced: string | null; referenced_columns: string[] | null }>(db, `SELECT k.conname AS name, k.contype AS type,
      ARRAY (SELECT a.attname::TEXT FROM pg_catalog.unnest(k.conkey) WITH ORDINALITY AS u (attnum, position) JOIN pg_catalog.pg_attribute AS a ON a.attrelid = k.conrelid AND a.attnum = u.attnum ORDER BY u.position) AS columns,
      pg_catalog.pg_get_constraintdef(k.oid, TRUE) AS definition,
      CASE WHEN k.contype = 'f' THEN k.confrelid::pg_catalog.regclass::TEXT END AS referenced,
      CASE WHEN k.contype = 'f' THEN ARRAY (SELECT a.attname::TEXT FROM pg_catalog.unnest(k.confkey) WITH ORDINALITY AS u (attnum, position) JOIN pg_catalog.pg_attribute AS a ON a.attrelid = k.confrelid AND a.attnum = u.attnum ORDER BY u.position) END AS referenced_columns
    FROM pg_catalog.pg_constraint AS k
    WHERE k.conrelid = $1::pg_catalog.regclass AND k.contype IN ('p', 'f', 'c', 'u', 'x')
    ORDER BY k.conname`, [table]);
  const indexes = await query<{ name: string; columns: string[]; method: string; unique: boolean }>(db, `SELECT c.relname AS name, m.amname AS method, i.indisunique AS unique,
      ARRAY (SELECT pg_catalog.pg_get_indexdef(i.indexrelid, k, TRUE) FROM pg_catalog.generate_series(1, i.indnkeyatts) AS k ORDER BY k) AS columns
    FROM pg_catalog.pg_index AS i JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid JOIN pg_catalog.pg_am AS m ON m.oid = c.relam
    WHERE i.indrelid = $1::pg_catalog.regclass
    ORDER BY c.relname`, [table]);
  const primary = constraints.rows.find(row => row.type === 'p');
  return {
    ...summary,
    columns: columns.rows.map(row => ({ name: row.name, type: row.type, notNull: row.not_null })),
    primaryKey: primary ? { name: primary.name, columns: primary.columns } : null,
    foreignKeys: constraints.rows.filter(row => row.type === 'f')
      .map(row => ({ name: row.name, columns: row.columns, references: `${row.referenced} (${(row.referenced_columns ?? []).join(', ')})` })),
    indexes: indexes.rows.map(row => ({ name: row.name, columns: row.columns, method: row.method, unique: row.unique })),
    constraints: constraints.rows.filter(row => row.type in constraintTypes)
      .map(row => ({ name: row.name, type: constraintTypes[row.type] as ProjectionConstraint['type'], definition: row.definition })),
    triggers: await triggersOf(db, name),
  };
}

function quoteIdentifier(value: string): string
{
  return `"${value.replace(/"/g, '""')}"`;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The quoted values of an equality on "new.<column>" in a deparsed WHEN clause, for example
// new.event = 'a'::text or new.event = ANY (ARRAY['a'::text, 'b'::text]). A negation, such as
// new.event <> ALL (...), matches each other value, so it gives no list.
function whenValues(definition: string, column: string): string[]
{
  const match = new RegExp(`new\\.${column}\\s*(=\\s*ANY\\s*\\(|=)([^]*?)(?=new\\.|$)`, 'iu').exec(definition);
  if (!match?.[2]) return [];
  return [...match[2].matchAll(/'((?:[^']|'')*)'/gu)].map(value => (value[1] ?? '').replace(/''/g, '\''));
}

// The catalog does not record which table a trigger changes. The read follows the calls from
// the function of each trigger on the log through the routines of the public schema, and
// searches their source for an INSERT, UPDATE or DELETE of the table. This finds the writes of
// the system, which write each table by its name in static SQL. A write in dynamic SQL is not
// found.
async function triggersOf(db: Queryable, table: string): Promise<ProjectionTrigger[]>
{
  const triggers = await query<{ trigger: string; routine: string; definition: string }>(db, `SELECT t.tgname AS trigger, p.proname AS routine, pg_catalog.pg_get_triggerdef(t.oid, TRUE) AS definition
    FROM pg_catalog.pg_trigger AS t JOIN pg_catalog.pg_proc AS p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'public.log'::pg_catalog.regclass AND NOT t.tgisinternal
    ORDER BY t.tgname`);
  const routines = await query<{ name: string; source: string }>(db, `SELECT p.proname AS name, p.prosrc AS source
    FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prolang IN (SELECT l.oid FROM pg_catalog.pg_language AS l WHERE l.lanname IN ('plpgsql', 'sql'))`);
  const sources = new Map(routines.rows.map(row => [row.name, row.source]));
  const names = [...sources.keys()];
  const calls = new Map<string, string[]>();
  for (const [name, source] of sources) calls.set(name, names.filter(other => other !== name && new RegExp(`\\b${escapeRegExp(other)}\\s*\\(`, 'u').test(source)));
  const target = escapeRegExp(table);
  const patterns: [ProjectionAction, RegExp][] = [
    ['insert', new RegExp(`\\bINSERT\\s+INTO\\s+(?:public\\.)?"?${target}"?(?![\\w$])`, 'iu')],
    ['update', new RegExp(`\\bUPDATE\\s+(?:public\\.)?"?${target}"?(?![\\w$])`, 'iu')],
    ['delete', new RegExp(`\\bDELETE\\s+FROM\\s+(?:public\\.)?"?${target}"?(?![\\w$])`, 'iu')],
  ];
  const upsert = new RegExp(`\\bINSERT\\s+INTO\\s+(?:public\\.)?"?${target}"?(?![\\w$])[^;]*\\bON\\s+CONFLICT\\b[^;]*\\bDO\\s+UPDATE\\b`, 'iu');
  const result: ProjectionTrigger[] = [];
  for (const trigger of triggers.rows)
  {
    const reached = new Set([trigger.routine]);
    const pending = [trigger.routine];
    while (pending.length)
    {
      for (const called of calls.get(pending.pop() as string) ?? []) if (!reached.has(called))
      {
        reached.add(called);
        pending.push(called);
      }
    }
    const actions = patterns.filter(([, pattern]) => [...reached].some(routine => pattern.test(sources.get(routine) ?? ''))).map(([action]) => action);
    // An INSERT … ON CONFLICT … DO UPDATE also replaces rows of the table.
    if (!actions.includes('update') && [...reached].some(routine => upsert.test(sources.get(routine) ?? ''))) actions.splice(actions.includes('delete') ? actions.indexOf('delete') : actions.length, 0, 'update');
    if (!actions.length) continue;
    result.push({ trigger: trigger.trigger, aggregate: whenValues(trigger.definition, 'aggregate')[0] ?? null, events: whenValues(trigger.definition, 'event'), actions });
  }
  return result;
}
