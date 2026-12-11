# RFC 0029: Dead letters

2026-11-23 · Developer and Claude Code · Outcome: accepted, built · Revised 2026-11-29:
handled dead letters

Follows RFC 0028, item 3a of the open items.

## Problem

- A closure releases only unconfirmed work (RFC 0026). Confirmed work stays with the closed
  consumer, so it is never processed twice (RFC 0028).
- After the closure, nobody knows what happened to that work. The consumer took it, but
  did not finalize it. The new connection is a new consumer, so it cannot finalize it.
- The ongoing list (`consumer_queue_read_ongoing`) shows this work as if it is still in
  progress.

## Decision

The developer: confirmed work that is not finalized when its connection closes is a dead
letter. What to do with it depends on the domain, so the stream does not resolve it. The
stream records it, removes it from the ongoing list, and shows it in a dead-letter list.

1. **Event.** "event dead-lettered", subject "consumer coordination", body
   `{event_id, consumer_group_name, consumer_id}`. Only the system appends it. A client
   gets SQLSTATE 42501.
2. **When.** Before each assignment, the closed-connection check of a group appends it
   once for each confirmed, not finalized row in that group of a closed connection. This
   is the same place where the group releases unconfirmed work (RFC 0026).
   - Each group records its own dead letters under its own lock. A dead letter for
     another group would take that lock out of name order, and can deadlock (RFC 0036,
     DL1).
   - The check also reads the draining consumers: offline, but still holding such work.
     The projections of "consumer unregistered" and "connection closed" set the mark, and
     those of "event finalized" and "event dead-lettered" clear it when the last such work
     ends. So a consumer that unregistered before its connection closed is found (RFC 0036,
     DL3), with no search of the queue on each assignment.
   - The query for dead letters runs only when the check finds a closed connection.
   - It is appended there, not by the projection of "connection closed", because a
     projection that appends would append again at each replay (ADR B02).
3. **Projection.** A column `consumer_dead_lettered_queued_event` on `consumer_queues`,
   set from the event ID time. The projection rejects a row that is not confirmed, or
   already finalized.
4. **Lists.**
   - The ongoing list and its partial indexes exclude dead letters.
   - A new list, with partial indexes in the same form as the other lists. Granted to
     `reader_consumer_queue`:

     ```sql
     consumer_queue_read_dead_letters (subject_filter TEXT DEFAULT NULL,
       group_filter TEXT DEFAULT NULL, consumer_filter UUID DEFAULT NULL,
       row_limit INTEGER DEFAULT 100)
     RETURNS TABLE (event_id, event_subject, consumer_group_name, consumer_id,
       consumer_assigned_queued_event, consumer_confirmed_queued_event,
       consumer_dead_lettered_queued_event)
     ```

     Oldest dead letter first. Each filter is optional. The group filter is normalized.
     The row limit is 1 to 10000.

Why a column, not a new table: the other lists read `consumer_queues` through partial
indexes. A column keeps that form. The ongoing indexes then stay small, because a dead
letter leaves them. A separate table would leave each dead letter in the ongoing indexes,
and each ongoing read would need to exclude it.

## Changes

| Where                                   | Change                                                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sql/9-init.sql`                        | the contract of "event dead-lettered"                                                                                                            |
| `lineage/0016`                          | the new column                                                                                                                                   |
| `lineage/0030`–`0032`                   | the ongoing indexes exclude dead letters                                                                                                         |
| `lineage/0063`, `0047`                  | each group's check appends its "event dead-lettered"; a closed connection's other groups with such work are added                                |
| new lineage files                       | the projection and its trigger, the dead-letter indexes, and the list                                                                            |
| `tests/pgtap/`                          | a new file `dead-letters.sql`                                                                                                                    |
| `tests/*.feature`                       | a rule for dead letters, the list scenarios, and the access matrix                                                                               |
| `qa/capacity.js`, `qa/capacity-core.js` | the seeded closed consumer's confirmed work becomes dead letters, as its projection would write it. New read workloads for the dead-letter list. |
| SOP 0010                                | a consumer that restarts finds its old confirmed work in the dead-letter list                                                                    |
| `qa/replay-order.js`                    | "event dead-lettered" comes after "connection closed"                                                                                            |

## Tests

- A closure dead-letters each confirmed, not finalized row of the connection, in each of
  its groups, once, at that group's next assignment.
- A consumer that unregistered, then closed, has its confirmed work dead-lettered.
- A closure found in one group does not lock another group (`qa/dead-letter-lock.js`).
- It does not dead-letter unconfirmed rows, which it releases, or finalized rows.
- A dead letter is not in the ongoing list, and is in the dead-letter list, with each
  filter.
- A client cannot append "event dead-lettered".
- The list is private to `reader_consumer_queue`.
- A replay gives the same dead letters.

## Handled dead letters (2026-11-29)

Was open: how a domain service marks a dead letter as handled. Designed and built.

The developer decided the event, the entry point, the projection and the list. Claude Code
decided the details marked (C).

1. **Event.** "dead letter handled", subject "consumer coordination", body
   `{event_id, consumer_group_name}`. No `consumer_id`: the handler is the connection that
   appends it, which the event references (ADR B05).
2. **Entry point.** `consumers_handle_dead_letter_with_retry (consumer_group_name,
   dead_letter_event_id, OUT event_id)`. The append entry point rejects the event with
   SQLSTATE 42501.
   - (C) Granted to `writer_event_stream` and `publisher_event_stream`, as confirm and
     unregister. Handling is part of the consumer's work, not a new capability, so no new
     role (ADR C04).
   - (C) The handler must be an online consumer of the group, or SQLSTATE 42501. This makes
     it "the group's service", in the same way that only the consumer's own connection
     reports progress. A restarted service registers, reads the list and handles.
   - Revised 2026-12-07 (RFC 0051): the developer removed this rule. Any connection can
     handle a dead letter, for example the admin portal. The event references the
     connection, and `connections` records its login, so the log still shows who handled
     it (ADR B05).
3. **Projection.** A column `consumer_handled_queued_event`, set from the event ID time. It
   fails with SQLSTATE 55000 for a row that is not a dead letter in that group, or that is
   already handled. It shares the trigger of the rare events (RFC 0035): a trigger of its
   own would test its WHEN clause on each append.
4. **List.** `consumer_queue_read_dead_letters` hides handled dead letters. A new last
   parameter `handled_filter BOOLEAN DEFAULT FALSE` shows only the handled ones. The rows
   have the handled time.
   - The five list indexes add `AND consumer_handled_queued_event IS NULL`, so the default
     view still reads only open dead letters (as RFC 0035 did for expired work).
   - (C) One index for the handled view, by group: `(consumer_group_name,
     consumer_dead_lettered_queued_event, event_id) WHERE consumer_handled_queued_event IS
     NOT NULL`. Handled rows only grow, and the handled view is the history of a group's
     service, so the group filter reads it in order. The other filters read it with a filter
     or a sort. Five more indexes would each test their predicate on each queue change.
5. **Replay order.** "dead letter handled" comes after its "event dead-lettered"
   (`qa/replay-order.js`), in the group's order. Until 2026-12-07 it also came after the
   handler's "consumer registered" in the group. A connection closes only after its last append.

Cost on the hot paths: one more name in the WHEN clause of the shared trigger, which each
append tests, a name compare on the append entry point, and the predicate tests of the
indexes. Not measured.

## Cost (2026-11-25)

A first version searched the queue for offline consumers on each assignment. Capacity A-B-A
against `b1c24d3` (before the review fixes) gave 0.72–0.94 of the earlier commits per
second, and about 4.3 ms of the search for each publication in `publish-fanout`. With the
draining mark: 0.91–0.99, within the spread of the two baseline runs. The check alone takes
25–29 µs, against 24–26 µs before (`make bench-micro`). Reports: local
`.agents/benchmarks/capacity/rfc0036-*.json` and `.agents/benchmarks/micro/rfc0036-*.json`.
