# RFC 0056: Sequential event ID

2026-12-07 · Developer and Claude Code · Outcome: open, benchmark first

## Proposal

The developer proposes to replace the UUIDv7 event ID with an incremented number, and to
keep the time of the event in a second column (2026-12-07).

## Now

- `log.event_id` is a UUIDv7 (16 bytes) from `uuidv7()`. Its first 48 bits are the
  milliseconds since 1970. The replay order is the event ID order (ADR B02).
- `log_insert` takes the aggregate lock, then makes the ID. Thus the ID order is the commit
  order in one aggregate, and in one consumer group (SOP 0002).
- The time of an event comes from its ID (`uuid_extract_timestamp`, 19 places).
  `event_id_lower_bound` changes a time to the lowest ID of that time, for the statistics
  reads (RFC 0051).
- The event ID is in the primary key of the log, in `consumer_queues` (foreign key), in
  `aggregates` (RFC 0055), in about 90 lineage files, in the SDK and in the portal.

## Problems of the UUIDv7

| Problem                               | Effect                                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The order depends on the server clock | If the clock steps back, related events in different sessions can be misordered, and a replay fails (ADR B02, consequences).                                                         |
| 16 bytes                              | Each key and each foreign key on the event ID is twice the size of a `BIGINT`. `aggregates` has 1,877 MB at 10M events (RFC 0055), and the ID is about a third of each row.          |
| The time is in the ID                 | The time has only millisecond precision, and a time range needs `event_id_lower_bound`. The time cannot be correct and the order correct at the same time when the clock steps back. |
| Random bits                           | In one millisecond, two sessions get IDs in a random order. In one aggregate the lock prevents this, but across aggregates the order in one millisecond is random.                   |

## Options

| Option                     | Event ID                                      | Time                                       | Notes                                                                           |
| -------------------------- | --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------- |
| A. Now                     | UUIDv7                                        | From the ID                                | No change.                                                                      |
| B. Sequence and time       | `BIGINT` from a sequence, made after the lock | `recorded_at TIMESTAMPTZ`, a second column | The proposal. 8 + 8 bytes in the log. The keys in the other tables are 8 bytes. |
| C. Sequence, time and UUID | As B                                          | As B                                       | B, plus a UUID for references outside the database. 32 bytes in the log.        |

## What option B changes

- **Order.** The sequence decides the order, not the clock. A clock step changes only
  `recorded_at`. The order rule of ADR B02 stays: the number is made after the lock, so in
  one aggregate and one group the number order is the commit order.
- **Gaps.** A rollback uses a number. Thus the numbers have gaps. A reader must never take
  a gap as a missing event.
- **Commit order across aggregates.** As now, a later number can commit before an earlier
  one. A reader that follows the log by number can miss an event that commits late. This
  is the same as now, and the consumers do not read the log in that way (ADR E02).
- **Time ranges.** The statistics read by `recorded_at`. The log needs an index for it: a
  BRIN index is small, because the time and the number grow together. Or a read finds the
  first number of a time with a search on the number.
- **Replay.** A replay inserts the stored number and the stored time. The sequence must
  then start after the highest number (`setval`).
- **SDK and portal.** A `BIGINT` is larger than a JavaScript number can hold exactly
  (2^53). The SDK gives the ID as a text or a `bigint`, never as a number.
- **Size.** In `aggregates`, `consumer_queues` and their indexes, each ID shrinks from 16 to
  8 bytes.
- **Global uniqueness.** A UUID is unique in all databases. A number is unique in one log
  only. Option C keeps a UUID for references outside the database, at a cost.
- **Information.** A reader of an ID sees how many events are older. A UUIDv7 shows the
  time instead.
- **Amazon RDS.** Sequences and BRIN work on RDS (ADR A02).

## Questions for the developer

1. Is a global UUID needed for references outside the database (option C), or is B
   enough?
2. The name of the column: `event_id` stays, with the type `BIGINT`, or a new name, such as
   `position` or `sequence`? A new name changes the ubiquitous language (SOP 0014).
3. Does `recorded_at` come from `clock_timestamp()` at the insert, or from
   `transaction_timestamp()`? The first is closer to the append. The second is the same for
   each event of a batch.

## Benchmark plan (SOP 0006, ADR A09)

1. **Isolated** (`make bench-micro`, a new step). The cost of the ID for each append:
   `uuidv7()` against `nextval()` with a cache of 1 and of 32, for 1 and for 8 sessions. The
   cost of the insert into the log, `aggregates` and `consumer_queues` with each key.
2. **Reads.** The timeline, the roots page and the statistics reads, with a UUID key
   against a `BIGINT` key and a BRIN index on `recorded_at`. Sizes of the tables and
   indexes at 10M events.
3. **Overall** (`make bench PROFILE=capacity`). The chosen option against now.

## Decision

Open. The developer answers the questions, then the benchmark runs, then the numbers go to
the developer before the build. There are no migrations during development (ADR A03), so
the build changes `sql/` and `lineage/` in place, and a new database starts from them.
ADR B02, SOP 0002 and RFC 0055 change with it.
