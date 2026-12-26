import { readFileSync } from 'node:fs';

// The designs of the step backpressure-cost (RFC 0069, "Cost of the limits"). Each design is the
// frozen build of the limits (qa/backpressure-limits-counts.sql, the design `counts`) or the lineage
// of a projection, with the changes that this file names. A change whose text is not in the
// routine, the given number of times, stops the step.
export function edited(name, text, changes)
{
  return changes.reduce((result, [from, to, times = 1]) =>
  {
    const parts = result.split(from);
    if (parts.length !== times + 1) throw new Error(`backpressure-cost: the design ${name} finds ${parts.length - 1} of ${times} copies of: ${from.trim().slice(0, 80)}`);
    return parts.join(to);
  }, text);
}

const limitsUpdate = indent => ['UPDATE', '  consumer_group_limits AS limited', 'SET', '  limit_consumer_unconfirmed = limited.limit_consumer_unconfirmed', 'WHERE', '  limited.consumer_group_name = group_name;'].map(line => indent + line).join('\n') + '\n';
const passCounts = `        IF limits.limit_group_unconfirmed IS NOT NULL THEN
          allowance := LEAST (allowance, limits.limit_group_unconfirmed - qa_consumer_queues_held (group_name, FALSE, limits.limit_group_unconfirmed));
        END IF;
        IF limits.limit_group_unfinished IS NOT NULL THEN
          allowance := LEAST (allowance, limits.limit_group_unfinished - qa_consumer_queues_held (group_name, FALSE, limits.limit_group_unfinished) - qa_consumer_queues_held (group_name, TRUE, limits.limit_group_unfinished));
        END IF;
`;
const consumerCount = `limits.limit_consumer_ongoing <=
    (
      SELECT
        COUNT(*)
      FROM
        consumer_queues_unfinished (group_name, ARRAY[consumers_confirm.consumer_id], TRUE)
    )`;
const groupCount = 'limits.limit_group_ongoing <= qa_consumer_queues_held (group_name, TRUE, limits.limit_group_ongoing)';
const finalizePass = `    PERFORM
      consumer_queues_assign_waiting (ARRAY[group_name]);
`;
const limitedChoice = 'consumer_queues_select_limited (group_name, closed_consumers, chosen_consumers, limits.limit_consumer_unconfirmed, limits.limit_consumer_unfinished)';

// One part of the cost less in each design. None of them is correct: they only give the cost of the part.
const parts = {
  no_update: [[limitsUpdate('      '), ''], [limitsUpdate('    '), '']],
  no_group_counts: [[passCounts, '        NULL;\n'], [groupCount, 'FALSE']],
  no_consumer_count: [[consumerCount, 'FALSE']],
  no_finalize_pass: [[finalizePass, '    NULL;\n']],
  plain_choice: [[limitedChoice, 'consumer_queues_select_consumer (group_name, chosen_consumers)', 2]]
};

// The stored counters: the row of the limits and the row of the consumer hold their unconfirmed and
// ongoing work, and the projections change them. Only the transitions of the step have them.
export const counterColumns = `ALTER TABLE consumer_group_limits
  ADD COLUMN qa_unconfirmed INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN qa_ongoing INTEGER NOT NULL DEFAULT 0;
ALTER TABLE consumers
  ADD COLUMN qa_unconfirmed INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN qa_ongoing INTEGER NOT NULL DEFAULT 0;`;
const countedChoice = `CREATE OR REPLACE FUNCTION qa_consumer_queues_select_counted (group_name TEXT, closed NUMERIC[], chosen NUMERIC[], unconfirmed_limit INTEGER, unfinished_limit INTEGER)
  RETURNS NUMERIC
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    registered.consumer_id
  FROM
    consumers AS registered
  CROSS JOIN LATERAL
  (
    SELECT
      registered.qa_unconfirmed + COALESCE(pg_catalog.cardinality(pg_catalog.array_positions(chosen, registered.consumer_id)), 0) AS held
  ) AS unconfirmed
  WHERE
    registered.consumer_group_name = group_name
    AND registered.consumer_offline IS NULL
    AND registered.consumer_id <> ALL (closed)
    AND unconfirmed.held < unconfirmed_limit
    AND (unfinished_limit IS NULL OR unconfirmed.held + registered.qa_ongoing < unfinished_limit)
  ORDER BY
    unconfirmed.held,
    (
      SELECT
        queued.consumer_confirmed_queued_event
      FROM
        consumer_queues AS queued
      WHERE
        queued.consumer_group_name = group_name
        AND queued.consumer_id = registered.consumer_id
        AND queued.consumer_confirmed_queued_event IS NOT NULL
      ORDER BY
        queued.consumer_confirmed_queued_event DESC
      LIMIT 1
    ) ASC NULLS FIRST,
    (
      SELECT
        queued.consumer_assigned_queued_event
      FROM
        consumer_queues AS queued
      WHERE
        queued.consumer_group_name = group_name
        AND queued.consumer_id = registered.consumer_id
        AND queued.consumer_assigned_queued_event IS NOT NULL
      ORDER BY
        queued.consumer_assigned_queued_event DESC
      LIMIT 1
    ) ASC NULLS FIRST,
    registered.consumer_id
  LIMIT 1
$$;
`;
// Moves the counters of the group, and of the consumer when the group has limits.
const move = (unconfirmed, ongoing) => `    UPDATE
      consumer_group_limits AS limited
    SET
      qa_unconfirmed = limited.qa_unconfirmed + ${unconfirmed},
      qa_ongoing = limited.qa_ongoing + ${ongoing}
    WHERE
      limited.consumer_group_name = target_group;
    IF FOUND THEN
      UPDATE
        consumers AS registered
      SET
        qa_unconfirmed = registered.qa_unconfirmed + ${unconfirmed},
        qa_ongoing = registered.qa_ongoing + ${ongoing}
      WHERE
        registered.consumer_group_name = target_group
        AND registered.consumer_id = target_consumer;
    END IF;
`;
const counterQueued = [['  RETURN NULL;\n', `  IF NEW.event_body ? 'consumer_ids' THEN
    UPDATE
      consumer_group_limits AS limited
    SET
      qa_unconfirmed = limited.qa_unconfirmed + 1
    FROM
      ROWS FROM (pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_ids')) AS queued (consumer_group_name, consumer_id)
    WHERE
      limited.consumer_group_name = queued.consumer_group_name
      AND queued.consumer_id IS NOT NULL;
    IF FOUND THEN
      UPDATE
        consumers AS registered
      SET
        qa_unconfirmed = registered.qa_unconfirmed + 1
      FROM
        ROWS FROM (pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_ids')) AS queued (consumer_group_name, consumer_id)
        JOIN consumer_group_limits AS limited ON limited.consumer_group_name = queued.consumer_group_name
      WHERE
        registered.consumer_group_name = queued.consumer_group_name
        AND registered.consumer_id = queued.consumer_id::NUMERIC;
    END IF;
  END IF;
  RETURN NULL;
`]];
const counterProgressed = [['  ELSE\n    IF queued', `${move(-1, 1)}  ELSE\n    IF queued`], ['    -- The consumer stops draining', `${move(0, -1)}    -- The consumer stops draining`]];
const counters = [
  // The pass updates the row in each call, as before, and the row gives the counts.
  [limitsUpdate('      '), limitsUpdate('      ').replace(';\n', `
      RETURNING
        LEAST (allowance, limited.limit_group_unconfirmed - limited.qa_unconfirmed, limited.limit_group_unfinished - limited.qa_unconfirmed - limited.qa_ongoing) INTO allowance;
`)],
  [passCounts, '        NULL;\n'],
  [limitedChoice, limitedChoice.replace('consumer_queues_select_limited', 'qa_consumer_queues_select_counted'), 2],
  // The projection updates the row after the append, so the confirmation needs no other update.
  [limitsUpdate('    '), ''],
  [groupCount, `limits.limit_group_ongoing <=
    (
      SELECT
        counted.qa_ongoing
      FROM
        consumer_group_limits AS counted
      WHERE
        counted.consumer_group_name = group_name
    )`],
  [consumerCount, `limits.limit_consumer_ongoing <=
    (
      SELECT
        registered.qa_ongoing
      FROM
        consumers AS registered
      WHERE
        registered.consumer_group_name = group_name
        AND registered.consumer_id = consumers_confirm.consumer_id
    )`],
  [finalizePass, `    IF consumer_queues_next_waiting (group_name, '{}', 'Infinity'::NUMERIC, pg_catalog.clock_timestamp()) IS NOT NULL THEN
      PERFORM
        consumer_queues_assign_waiting (ARRAY[group_name]);
    END IF;
`]
];

// The routines of each design, and if its group has limits. Each design replaces the same
// routines. `lineage` has the definitions of the lineage: the three routines, and the two projections.
export function backpressureDesigns(lineage)
{
  const read = file => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
  const counts = read('backpressure-limits-counts.sql');
  const before = read('backpressure-limits-before.sql');
  const finalize = counts.slice(counts.indexOf('CREATE OR REPLACE PROCEDURE consumers_finalize '));
  const projections = `${lineage.queued};\n${lineage.progressed};\n`;
  const counted = edited('counters', counts, counters) + edited('counters', lineage.queued, counterQueued) + ';\n' + edited('counters', lineage.progressed, counterProgressed) + ';\n';
  return {
    before: { routines: before + finalize + projections, limited: false, old: true },
    control: { routines: before + finalize + projections, limited: false, old: true },
    counts: { routines: counts + projections, limited: true },
    ...Object.fromEntries(Object.entries(parts).map(([name, changes]) => [name, { routines: edited(name, counts, changes) + projections, limited: true }])),
    no_parts: { routines: edited('no_parts', counts, Object.values(parts).flat()) + projections, limited: true },
    lineage: { routines: `${lineage.limits};\n${projections}`, limited: true },
    counters: { routines: counted, limited: true },
    counters_no_limits: { routines: counted, limited: false }
  };
}
export const counterRoutines = countedChoice;
