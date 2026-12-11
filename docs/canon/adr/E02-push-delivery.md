# ADR E02: Events are pushed to consumers

Status: Accepted · 2026-11-08, confirmed 2026-11-09, recovery revised 2026-11-29 and
2026-12-08, connection watcher 2026-12-08, as a loop 2026-12-09

## Context

Consumers are expected to stay online. Delivery should be fast and controlled by the
database, not by consumers querying for work.

## Decision

- When an event is published, each subscribed group gets it assigned to one of its
  online consumers, preferring the least busy.
- Consumers do not pull work.
- Recovery is event-driven. Each assignment in a group first finds the consumers whose
  connection closed. Their unfinished work goes back to the group or becomes a dead letter,
  as the recovery mode and the recovery limit of its subscription say (RFC 0026, RFC 0029,
  RFC 0057). The default gives back unconfirmed work, up to 3 times, and makes confirmed work
  a dead letter. Work that goes back keeps its place in the event order.
- Delivery is at least once. With `DLQ_RECOVERY`, confirmed work can go to a second
  consumer, and the notification gives the attempt number, so the consumer can find a side
  effect that an earlier attempt started.
- Waiting work is assigned after each publication, registration, confirmation and
  unregister (RFC 0023). A paced group is also stepped by the pacer (RFC 0035).
- A system job, the connection watcher, finds the closed consumers at a short interval, and runs
  the assignment in their groups (RFC 0057). It reads the live connections only to find
  them, and appends nothing when it finds none.
- Queues are derived from the log (ADR B01).

## Consequences

- Assignment cost must not grow with history.
- A group with no new events gets back the work of a closed consumer within about one
  interval of the connection watcher (RFC 0057, "Watcher: the interval"). This is a poll of
  the live connections, not of the work. An idle round reads two small indexes and the
  activity once, and writes nothing to the log. The job starts one run each minute, and the
  run loops. The start of a process of pg_cron costs 10 to 100 times more than an idle round
  (RFC 0057, run e). RFC 0027, section 4, rejected a poll before the recovery modes.
