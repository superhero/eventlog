# RFC 0021: Queue history and partitions

2026-11-13 · Developer and Claude Code · Outcome: design 1 (index) implemented

Follows RFC 0001: how the queue history is bounded.

## Discussion

- **Finding:** each publication ranks the group's online consumers by their last
  assignment and last confirmation. It reads the group's whole queue history to find them,
  so publication becomes slower as the history grows.
- **Developer:** partition the queue by how it is used: what is in the queue now, what
  finished recently, and what is archived. Decide by test: benchmark each design, with
  larger synthetic data, and keep smaller sizes where they matter.

## Benchmark (2026-11-13)

`make bench PROFILE=history`: the same seed for each design. Finished work spreads over
70 days, then up to 100 unfinished rows. One group, two consumers, 3 repetitions of 5 s.
Median publications per second, and p95 latency at 1 writer:

| History rows | 0 Current    | 1 Index        | 2 State partitions | 3 Weekly partitions | 4 = 2 + 1    |
| ------------ | ------------ | -------------- | ------------------ | ------------------- | ------------ |
| 1,000        | 851 (1.0 ms) | 1,537 (0.6 ms) | 583 (1.5 ms)       | 610 (1.4 ms)        | 721 (1.2 ms) |
| 10,000       | 374 (1.8 ms) | 1,561 (0.6 ms) | 525 (1.6 ms)       | 536 (1.5 ms)        | 706 (1.2 ms) |
| 100,000      | 50 (78 ms)   | 1,422 (0.7 ms) | 269 (2.9 ms)       | 204 (4.2 ms)        | 719 (1.2 ms) |
| 1,000,000    | 4.8 (256 ms) | 1,477 (0.6 ms) | 36 (83 ms)         | 25 (91 ms)          | 711 (1.2 ms) |

Designs:

1. **Index:** no partitions. Two indexes on (group, consumer, time). The ranking reads the
   last assignment and the last confirmation of each online consumer from the end of the
   index.
2. **State partitions:** queued, finished and archived, by an expression on the times. A
   `queue archived` event moves finished rows older than a cut-off to the archive. The
   ranking reads queued and finished rows.
3. **Weekly partitions:** by finalization time. Unfinished rows are in the default
   partition. A scheduled job adds each week's partition as a structure event. The ranking
   reads unfinished rows and the last 7 days.
4. **Design 2 with the index and ranking of design 1.**

Findings:

- Only the index removes the dependence on history size. Partitions alone still read
  every recent row.
- Partitions cost about 0.45 ms on each publication, also with the index (design 4). The
  insert into the stream takes 0.18 ms instead of 0.05 ms, because the queue row is routed
  to a partition.
- With partitions, (group, event) cannot be unique: the key is an expression or nullable.
- Not measured yet: confirmation and finalization (with partitions they check every
  partition, and in design 2 finalization moves the row), the archive job, and a search
  for stuck work (RFC 0001, problem B).

## Reads and writes (2026-11-13)

- **Developer:** did the benchmark measure writes too? Partitions should be better than
  an index on writes.
- **Added:** a lifecycle workload, in which each event is published, confirmed and
  finalized (three appends, and the queue row is updated twice). A history of 10,000,000
  rows, run once: the database is then 5.8 GB, with 1 GiB of memory.

Median lifecycles or publications per second, and p95 latency, at 1 writer:

| Workload    | History rows | 0 Current      | 1 Index        | 2 State      | 3 Weekly     | 4 = 2 + 1    |
| ----------- | ------------ | -------------- | -------------- | ------------ | ------------ | ------------ |
| Lifecycle   | 1,000        | 612 (1.6 ms)   | 788 (1.3 ms)   | 477 (2.1 ms) | 399 (2.4 ms) | 521 (1.8 ms) |
| Lifecycle   | 100,000      | 55 (75 ms)     | 772 (1.4 ms)   | 253 (3.2 ms) | 184 (30 ms)  | 678 (1.5 ms) |
| Lifecycle   | 1,000,000    | 4.8 (302 ms)   | 775 (1.3 ms)   | 37 (81 ms)   | 23 (92 ms)   | 675 (1.5 ms) |
| Lifecycle   | 10,000,000   | none completed | 777 (1.3 ms)   | 3.6 (376 ms) | 1.8 (587 ms) | 679 (1.5 ms) |
| Publication | 10,000,000   | none completed | 1,522 (0.6 ms) | 3.6 (300 ms) | 1.8 (575 ms) | 711 (1.2 ms) |

Findings:

- The index design is also the fastest on writes, at every size. Its index keys end with
  a time, so new entries go to the end of the index. Writes and the ranking touch only the
  newest pages, which stay in memory when the table does not.
- Partitions add routing on every write. Design 4 is about 13 % slower than design 1 on
  the lifecycle, at every size.
- Design 3 failed at 10,000,000 rows with 4 writers: calls exceeded the 1 s statement
  timeout. The lifecycle workload then lost track of events whose confirmation failed. The
  workload now tracks each event when its publication commits.
- Still not measured: the archive job, and a search for stuck work.

Reports and design scripts: `.agents/benchmarks/history/`.

## Outcome (2026-11-13)

- **Developer:** go with the index. Adjust it later if new requirements appear.
- Design 1 is implemented: two index events in the lineage, and the new ranking query.
- Capacity benchmark against RFC 0020 step 3: history workloads 1.7 to 4.3 times faster.
  Other workloads 0.89 to 1.14, no consistent change. Publications stay near 1,500 per
  second at 1 writer up to 10,000,000 rows of history.
- Open: after deployment, an index event on a populated table blocks the table's writes
  while the index builds, because a structure event cannot build it concurrently. See RFC 0031.

## Ongoing list (2026-11-13)

- **Developer:** no scheduled job. Work that is assigned and never finalized is a dead
  letter, but whether it is late depends on the consumer, so nothing acts on it. A query
  lists ongoing work, oldest assignment first, indexed by time and by subject, group and
  consumer. A consumer that restarts reads its own ongoing work if it needs it. A clean
  unregister reassigns unconfirmed work. Registration assigns waiting work (discussed
  later).
- **Implemented:** `consumer_queue_read_ongoing` for the new role `reader_consumer_queue`.
  Queue rows carry their event's subject. Three partial indexes hold only unfinished work.
- **Benchmark** (`PROFILE=history`, reader login, filters in turn), median at 1 writer:

  | History rows | Ongoing rows | Reads per second | p95     |
  | ------------ | ------------ | ---------------- | ------- |
  | 1,000,000    | 100          | 3,595            | 0.30 ms |
  | 1,000,000    | 10,000       | 3,408            | 0.32 ms |
  | 10,000,000   | 100,000      | 3,330            | 0.35 ms |

  The function takes about 0.08 ms in the database. Publication and lifecycle results are
  unchanged by the new column and indexes (1,441 and 750 per second at 10,000,000 rows).

## Unregister (2026-11-16)

- **Developer:** assigned work that is not confirmed was not accepted, so it can go to
  another consumer. Confirmed work was accepted: it stays with its consumer, even offline.
  A consumer can also come back online later.
- **Implemented:** the entry point `consumers_unregister_with_failure_logging`. It appends
  `consumer unregistered`, then for each unconfirmed row an `event assigned` to another
  online consumer, with the publication's notification, or an `event released` when no
  consumer is online. The row then waits. The append entry point rejects both events.
- **Regression found by the capacity benchmark:** `publish-no-subscriptions` fell to 0.22
  of the previous run. The `event queued` projection looked up the published event's
  subject in the stream. PL/pgSQL cached a plan from the nearly empty table at the start of
  the workload, a full scan, and kept it while the table grew. Fixed: the `event queued`
  body carries the subject, so the projection needs no lookup.
- **Benchmark after the fix** against the index run: geometric mean 0.95, range 0.75 to
  1.17. The lowest values are history publications with one repetition. The plain stream
  append, which did not change, is 14 % slower in the same run, so most of the difference
  is variation between runs.

## Two lists (2026-11-16)

- **Developer:** unconfirmed work was not accepted. Confirmed work was. The ongoing list
  shows only confirmed work. A second list shows assigned work that is not confirmed,
  highest latency first.
- **Implemented:** `consumer_queue_read_ongoing` now lists confirmed work that is not
  finalized. `consumer_queue_read_unconfirmed` lists assigned work that is not confirmed,
  with its latency since the assignment. Both are for `reader_consumer_queue`, with the same
  filters. Each list has three partial indexes. A confirmation moves a row from one set to
  the other, so each write changes as many index entries as before.
- **Benchmark** (`PROFILE=history`, `b07-two-lists`), median at 1 writer:

  | List        | History rows | Unfinished rows | Reads per second | p95     |
  | ----------- | ------------ | --------------- | ---------------- | ------- |
  | Ongoing     | 1,000,000    | 100             | 4,216            | 0.26 ms |
  | Ongoing     | 10,000,000   | 100,000         | 3,130            | 0.37 ms |
  | Unconfirmed | 1,000,000    | 100             | 4,523            | 0.25 ms |
  | Unconfirmed | 1,000,000    | 10,000          | 2,193            | 0.49 ms |
  | Unconfirmed | 10,000,000   | 100,000         | 620              | 2.89 ms |

- **Finding:** with a consumer filter, PostgreSQL reads the time-only index and removes the
  rows of other consumers. In the seed, the filtered consumer has no unconfirmed rows, so
  each read goes through all of them (50,000 at 10,000,000 rows). The ongoing list has the
  same weakness. Its seed only gives the filtered consumer all the rows. Open.
- Lifecycle at 10,000,000 rows and 2 writers: p95 49 ms, against 3.8 ms in the previous
  run. One repetition only, not explained yet.
- **Designs compared** (`PROFILE=history`, `ONLY=` the read workloads and lifecycle at
  10,000,000 rows). The reads now also filter by the consumer that has rows. Median at 1
  reader:

  | Rows (history / unfinished) | List        | Baseline         | 1: `event_id` in keys | 2: 1 + time index only without filters |
  | --------------------------- | ----------- | ---------------- | --------------------- | -------------------------------------- |
  | 1,000,000 / 10,000          | Ongoing     | 2,303/s, 0.64 ms | 3,464/s, 0.38 ms      | 1,780/s, 1.02 ms                       |
  | 1,000,000 / 10,000          | Unconfirmed | 2,433/s, 0.55 ms | 3,412/s, 0.40 ms      | 1,770/s, 1.06 ms                       |
  | 10,000,000 / 100,000        | Ongoing     | 174/s, 20.4 ms   | 1,931/s, 0.85 ms      | 39/s, 158 ms                           |
  | 10,000,000 / 100,000        | Unconfirmed | 687/s, 2.97 ms   | 2,757/s, 0.64 ms      | 322/s, 7.56 ms                         |

  Reports: `b08-lists-baseline`, `b09-lists-option1`, `b10-lists-option2`.
- **Outcome:** design 1. The index gives the full order, so no sort step is needed, and
  PostgreSQL chooses the consumer index for both consumers. Design 2 makes the group filter
  read and sort all of the group's unfinished rows (109 ms per read at 10,000,000 rows).
- **Open:** a subject or group filter still reads the time index and removes the other
  rows. A quiet subject or group among busy ones reads more rows than it returns. See RFC 0033.
- Lifecycle at 10,000,000 rows varies between runs of the same code (one repetition each):
  759, 472 and 240 per second at 1 writer. The 49 ms p95 at 2 writers did not repeat
  (5.2 ms). These results cannot show a small change in write cost.
