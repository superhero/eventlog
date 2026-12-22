import assert from 'node:assert/strict';

// Replay applies events in event_id order (ADR B02). That works only if every event comes
// after the events its projection depends on. The probes before this one wrote from many
// sessions, so each dependency below is checked across sessions.
const dependencies = [
  {
    // The registration also creates the partition of the aggregate in the projection
    // aggregates (RFC 0055), so this rule covers the row of each event there too.
    name: 'an event comes after the registration of its contract',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS e
WHERE
  NOT EXISTS
  (
    SELECT
      1
    FROM
      log AS registered
    WHERE
      registered.aggregate = 'system contract'
      AND registered.event = 'contract registered'
      AND registered.event_body ->> 'aggregate' = e.aggregate
      AND registered.event_body ->> 'event' = e.event
      AND registered.event_body ->> 'version' = e.version
      AND registered.event_id <= e.event_id
  );`,
  },
  {
    name: 'event queued comes after the published event',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS queued
WHERE
  queued.aggregate = 'system consumer coordination'
  AND queued.event = 'event queued'
  AND (queued.event_body ->> 'event_id')::NUMERIC >= queued.event_id;`,
  },
  {
    name: 'an assignment comes after event queued and after the consumer registered',
    // event queued and event assigned list their groups and consumers at the same positions.
    // A consumer in event queued is chosen with the queueing, so the event itself is enough.
    sql: `WITH
  assigned AS
  (
    SELECT
      e.event_id,
      e.event_body ->> 'event_id' AS queued_event_id,
      listed.consumer_group_name,
      listed.consumer_id
    FROM
      log AS e
      CROSS JOIN LATERAL ROWS FROM (pg_catalog.jsonb_array_elements_text(e.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(COALESCE(e.event_body -> 'consumer_ids', '[]'::JSONB))) AS listed (consumer_group_name, consumer_id)
    WHERE
      e.aggregate = 'system consumer coordination'
      AND e.event IN ('event queued', 'event assigned')
      AND listed.consumer_id IS NOT NULL
  )
SELECT
  COUNT(*)::INTEGER AS violations
FROM
  assigned
WHERE
  NOT EXISTS
  (
    SELECT
      1
    FROM
      log AS queued
    WHERE
      queued.event = 'event queued'
      AND queued.event_body ->> 'event_id' = assigned.queued_event_id
      AND queued.event_body -> 'consumer_group_names' ? assigned.consumer_group_name
      AND queued.event_id <= assigned.event_id
  )
  OR NOT EXISTS
  (
    SELECT
      1
    FROM
      log AS registered
    WHERE
      registered.event = 'consumer registered'
      AND registered.event_body ->> 'consumer_id' = assigned.consumer_id
      AND normalize_lowercased_text (registered.event_body ->> 'consumer_group_name') = assigned.consumer_group_name
      AND registered.event_id < assigned.event_id
  );`,
  },
  {
    name: 'progress comes after the assignment',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS progress
WHERE
  progress.aggregate = 'system consumer coordination'
  AND progress.event IN ('event confirmed', 'event finalized')
  AND NOT EXISTS
  (
    SELECT
      1
    FROM
      log AS assigned
    WHERE
      assigned.event IN ('event queued', 'event assigned')
      AND assigned.event_body ->> 'event_id' = progress.event_body ->> 'event_id'
      AND assigned.event_body -> 'consumer_ids' ? (progress.event_body ->> 'consumer_id')
      AND assigned.event_id < progress.event_id
  );`,
  },
  {
    name: 'a release comes after the assignment it releases, and after the unregistration or the closed connection',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS released
WHERE
  released.aggregate = 'system consumer coordination'
  AND released.event = 'event released'
  AND
  (
    NOT EXISTS
    (
      SELECT
        1
      FROM
        log AS assigned
      WHERE
        assigned.event IN ('event queued', 'event assigned')
        AND assigned.event_body ->> 'event_id' = released.event_body ->> 'event_id'
        AND assigned.event_body -> 'consumer_ids' ? (released.event_body ->> 'consumer_id')
        AND assigned.event_id < released.event_id
    )
    OR NOT EXISTS
    (
      SELECT
        1
      FROM
        log AS unregistered
      WHERE
        (
          unregistered.event = 'consumer unregistered'
          AND unregistered.event_body ->> 'consumer_id' = released.event_body ->> 'consumer_id'
          OR unregistered.event = 'connection closed'
          AND unregistered.event_body ->> 'connection_id' = released.event_body ->> 'consumer_id'
        )
        AND unregistered.event_id < released.event_id
    )
  );`,
  },
  {
    // A closure recovers or dead-letters the unfinished work of a closed connection (RFC 0029,
    // RFC 0057). The projections need the assignment in the same group, and the decision
    // depends on the closure. The index builder dead-letters work that is not an index build at
    // once, unconfirmed and with its connection open (RFC 0031), so that dead letter needs no
    // closure. A dead letter of confirmed builder work, or of an index build, still needs one.
    name: 'a recovery or a dead letter comes after the assignment in its group, and after the closed connection',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS decided
WHERE
  decided.aggregate = 'system consumer coordination'
  AND decided.event IN ('event recovered', 'event dead-lettered')
  AND
  (
    NOT EXISTS
    (
      SELECT
        1
      FROM
        log AS assigned
        CROSS JOIN LATERAL ROWS FROM (pg_catalog.jsonb_array_elements_text(assigned.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(assigned.event_body -> 'consumer_ids')) AS assignment (consumer_group_name, consumer_id)
      WHERE
        assigned.event IN ('event queued', 'event assigned')
        AND assigned.event_body ->> 'event_id' = decided.event_body ->> 'event_id'
        AND assignment.consumer_group_name = decided.event_body ->> 'consumer_group_name'
        AND assignment.consumer_id = decided.event_body ->> 'consumer_id'
        AND assigned.event_id < decided.event_id
    )
    OR
    (
      NOT EXISTS
      (
        SELECT
          1
        FROM
          log AS closed
        WHERE
          closed.aggregate = 'system connection'
          AND closed.event = 'connection closed'
          AND closed.event_body ->> 'connection_id' = decided.event_body ->> 'consumer_id'
          AND closed.event_id < decided.event_id
      )
      AND NOT
      (
        decided.event = 'event dead-lettered'
        AND decided.event_body ->> 'consumer_group_name' = 'index builder'
        AND NOT EXISTS
        (
          SELECT
            1
          FROM
            log AS confirmed
          WHERE
            confirmed.aggregate = 'system consumer coordination'
            AND confirmed.event = 'event confirmed'
            AND confirmed.event_body ->> 'event_id' = decided.event_body ->> 'event_id'
            AND confirmed.event_body ->> 'consumer_group_name' = decided.event_body ->> 'consumer_group_name'
            AND confirmed.event_body ->> 'consumer_id' = decided.event_body ->> 'consumer_id'
            AND confirmed.event_id < decided.event_id
        )
        AND NOT EXISTS
        (
          SELECT
            1
          FROM
            log AS stored
          WHERE
            stored.event_id = (decided.event_body ->> 'event_id')::NUMERIC
            AND stored.aggregate = 'system derived behavior'
            AND stored.event = 'concurrent index scheduled'
        )
      )
    )
  );`,
  },
  {
    // An administrator unregisters a consumer from another session (RFC 0051). The entry point
    // requires the consumer to be online, so the latest earlier event that changes the state
    // of that consumer in that group must be its registration. A "consumer unregistered" event
    // or a "connection closed" event puts the consumer offline (lineage 0020, 0071). A
    // consumer that unregisters itself does so in its own session, which is in order.
    name: 'an unregistration by another connection comes when the consumer is online',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS unregistered
WHERE
  unregistered.aggregate = 'system consumer coordination'
  AND unregistered.event = 'consumer unregistered'
  AND unregistered.connection_id IS DISTINCT FROM (unregistered.event_body ->> 'consumer_id')::NUMERIC
  AND
  (
    SELECT
      previous.event
    FROM
      log AS previous
    WHERE
      previous.event_id < unregistered.event_id
      AND
      (
        (
          previous.aggregate = 'system consumer coordination'
          AND previous.event IN ('consumer registered', 'consumer unregistered')
          AND previous.event_body ->> 'consumer_id' = unregistered.event_body ->> 'consumer_id'
          AND normalize_lowercased_text (previous.event_body ->> 'consumer_group_name') = normalize_lowercased_text (unregistered.event_body ->> 'consumer_group_name')
        )
        OR
        (
          previous.event = 'connection closed'
          AND previous.event_body ->> 'connection_id' = unregistered.event_body ->> 'consumer_id'
        )
      )
    ORDER BY
      previous.event_id DESC
    LIMIT 1
  ) IS DISTINCT FROM 'consumer registered';`,
  },
  {
    // The handler is any connection (RFC 0051), so only the dead letter must come first.
    name: 'a handled dead letter comes after its dead letter',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS handled
WHERE
  handled.aggregate = 'system consumer coordination'
  AND handled.event = 'dead letter handled'
  AND NOT EXISTS
    (
      SELECT
        1
      FROM
        log AS dead
      WHERE
        dead.aggregate = 'system consumer coordination'
        AND dead.event = 'event dead-lettered'
        AND dead.event_body ->> 'event_id' = handled.event_body ->> 'event_id'
        AND normalize_lowercased_text (dead.event_body ->> 'consumer_group_name') = normalize_lowercased_text (handled.event_body ->> 'consumer_group_name')
        AND dead.event_id < handled.event_id
    );`,
  },
  {
    // The step expires only queued work with a deadline (RFC 0035). It decides from the clock,
    // so the rule checks only the order of the events.
    name: 'an expiry comes after the event queued with a deadline in its group',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS expired
WHERE
  expired.aggregate = 'system consumer coordination'
  AND expired.event = 'event expired'
  AND NOT EXISTS
  (
    SELECT
      1
    FROM
      log AS queued
    WHERE
      queued.aggregate = 'system consumer coordination'
      AND queued.event = 'event queued'
      AND queued.event_body ->> 'event_id' = expired.event_body ->> 'event_id'
      AND queued.event_body -> 'consumer_group_names' ? normalize_lowercased_text (expired.event_body ->> 'consumer_group_name')
      AND queued.event_body ? 'deadline_at'
      AND queued.event_id < expired.event_id
  );`,
  },
  {
    // Expired work waits no more, so no assignment in its group comes after the expiry.
    name: 'no assignment comes after the expiry in its group',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS expired
  JOIN log AS assigned ON assigned.event_body ->> 'event_id' = expired.event_body ->> 'event_id'
WHERE
  expired.aggregate = 'system consumer coordination'
  AND expired.event = 'event expired'
  AND assigned.aggregate = 'system consumer coordination'
  AND assigned.event = 'event assigned'
  AND assigned.event_body -> 'consumer_group_names' ? normalize_lowercased_text (expired.event_body ->> 'consumer_group_name')
  AND assigned.event_id > expired.event_id;`,
  },
  {
    // The projection checks the stored body against its contract (RFC 0035).
    name: 'a schedule registration comes after the registration of its contract',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS scheduled
WHERE
  scheduled.aggregate = 'system consumer coordination'
  AND scheduled.event = 'schedule registered'
  AND NOT EXISTS
  (
    SELECT
      1
    FROM
      log AS registered
    WHERE
      registered.aggregate = 'system contract'
      AND registered.event = 'contract registered'
      AND registered.event_body ->> 'aggregate' = normalize_lowercased_text (scheduled.event_body ->> 'aggregate')
      AND registered.event_body ->> 'event' = normalize_lowercased_text (scheduled.event_body ->> 'event')
      AND registered.event_body ->> 'version' = scheduled.event_body ->> 'version'
      AND registered.event_id < scheduled.event_id
  );`,
  },
  {
    // The schedule lock orders a run with the registrations and removals of its schedule.
    name: 'a schedule run comes after its registration and its published event, before a later registration or removal of the schedule',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS run
  LEFT JOIN log AS registered ON registered.event_id = (run.event_body ->> 'schedule_event_id')::NUMERIC
  AND registered.aggregate = 'system consumer coordination'
  AND registered.event = 'schedule registered'
  AND registered.event_id < run.event_id
  LEFT JOIN log AS published ON published.event_id = (run.event_body ->> 'event_id')::NUMERIC
  AND published.event_id < run.event_id
WHERE
  run.aggregate = 'system consumer coordination'
  AND run.event = 'schedule run'
  AND
  (
    registered.event_id IS NULL
    OR published.event_id IS NULL
    OR EXISTS
    (
      SELECT
        1
      FROM
        log AS later
      WHERE
        later.aggregate = 'system consumer coordination'
        AND later.event IN ('schedule registered', 'schedule removed')
        AND normalize_lowercased_text (later.event_body ->> 'schedule_name') = normalize_lowercased_text (registered.event_body ->> 'schedule_name')
        AND later.event_id > registered.event_id
        AND later.event_id < run.event_id
    )
  );`,
  },
  {
    name: 'a connection closes after it is registered',
    sql: `SELECT
  COUNT(*)::INTEGER AS violations
FROM
  log AS closed
WHERE
  closed.aggregate = 'system connection'
  AND closed.event = 'connection closed'
  AND NOT EXISTS
  (
    SELECT
      1
    FROM
      log AS registered
    WHERE
      registered.aggregate = 'system connection'
      AND registered.event = 'connection registered'
      AND registered.event_id = (closed.event_body ->> 'connection_id')::NUMERIC
      AND registered.event_id < closed.event_id
  );`,
  },
];

export async function validateReplayOrder(client)
{
  console.log('Replay order: dependencies across sessions follow event_id order');
  const total = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log;")).rows[0].count;
  assert.ok(total > 100, 'the earlier probes wrote enough events to check');
  for (const dependency of dependencies)
  {
    const { violations } = (await client.query(dependency.sql)).rows[0];
    assert.equal(violations, 0, dependency.name);
  }
  console.log(`Replay order passed: ${dependencies.length} dependency rules over ${total} events`);
}
