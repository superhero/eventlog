# RFC 0053: Sortable dead letter list

2026-12-07 · Developer and Claude Code · Outcome: option A built for the admin portal
(RFC 0051), benchmark open

## Problem

- The admin portal (RFC 0051) shows the dead letters in a table. Each column title is a
  sort button: age, aggregate, root, event and consumer group. Each column sorts in
  ascending or descending order, one column at a time.
- `consumer_queue_read_dead_letters` returns one order only: the oldest dead letter first,
  then the event ID. An index gives this order, and the read turns sorting off
  (RFC 0033).
- The read does not return the root.

## Proposal (option A)

The read gets two new parameters:

| Parameter      | Values                                                | Default       |
| -------------- | ----------------------------------------------------- | ------------- |
| Sort column    | dead lettered, aggregate, root, event, consumer group | dead lettered |
| Sort direction | ascending, descending                                 | ascending     |

- **Default column:** the current index gives both directions. PostgreSQL can scan an
  index backward, so the descending order needs no new index.
- **Other columns:** each column needs its own index, or the read sorts the rows in
  memory.
- **In-memory sort:** this is enough while the open dead letters are few. The read
  comment already states that the open dead letters stay few.
- **Root:** the read gets the root from the log with a join on the event ID. The root
  stays only in the log.

## Option B (rejected)

The portal sorts one page of rows itself. The order is wrong when there are more dead
letters than one page.

## Built (Claude Code, 2026-12-07)

- The parameters are `sort_column` (`dead lettered`, `aggregate`, `root`, `event`,
  `consumer group`) and `descending`. A wrong value raises SQLSTATE 22023.
- The read returns the root and the event, from a join with the log on the event ID.
- **Default column:** the read keeps the shared filter helper and its indexes. For a
  descending order, each key of the order is descending, so PostgreSQL reads the index
  backward.
- **Other columns:** the read turns sorting on for its call only, with `set_config` in the
  routine. The `SET` clause of the routine restores the setting at the end of the call, so
  the session of the caller keeps its setting (ADR C02). The filters are plain equalities.
- **Tie order:** the event ID, in the same direction.

## Open items

1. **Handled dead letters.** The handled list only grows. An in-memory sort of that list
   can be slow. The read now allows each column for the handled list. Options: allow only
   the default column for the handled list, or require the consumer group filter for the
   other columns. The developer decides after item 2.
2. **Benchmark.** Measure the in-memory sort with many open and many handled dead letters
   (ADR A09). Not done yet.
