# RFC 0062: Due work in the order of the due times

2026-12-13 · Developer and Claude Code · Outcome: the developer chose the order of the due
times on 2026-12-13. Built and measured on 2026-12-14: each limit holds. The developer
accepted the result on 2026-12-14.

Follows RFC 0035 ("Result of the measured runs", "Result of part A after change 13") and
RFC 0036 (OL4).

## The story

As a service that consumes events from eventlog, I want the work that became due during
downtime to reach me soon after a restart, so that my service recovers by itself, and new
work does not wait behind the backlog.

Accepted when: the drain finishes without help, no pacer step holds the lock of its
consumer group for more than 750 ms, and the drain time does not grow as D². The 750 ms
target does not apply to a mass expiry (see "Mass expiry").

## The problem

The pacer step reads the due work of a consumer group whose time has passed, and takes the
oldest event first. The only index that finds this work has the order of the due times.
So each read takes all D passed rows, and sorts them to get the 100 lowest event IDs.

- A drain of D rows with k free consumers costs about D²/(2k) row reads (measured,
  RFC 0035). With 100 consumers a step reads twice, and with 200 consumers three times.
- From 10,000 due rows the planner reads `consumer_queues_unassigned` in the order of the
  event IDs, and removes the rows that are not due yet.
- With one consumer, 100,000 rows take 998 s. At 1,000,000 rows and 100 consumers a step
  takes up to 646 ms.

No index gives both conditions at once: the due time is a range, and the event ID is the
order. So a read in the order of the event IDs is O(D), or it reads work that is not due.

## Decision

1. **Order.** The pacer assigns due work in the order of the due times, earliest first.
   Two rows with the same due time have the order of their event IDs. This replaces "in
   event order" of 2026-11-28 for work with a due time.
2. **Work without a due time** counts with the time of its event ID, which is the time of
   its publication. So one step takes the work in the order in which it became ready to
   assign. Among work without a due time the order of the event IDs stays.
3. **Read.** The step reads the due index from its start, in the order of the index, and
   stops after 100 rows. A full batch that is used up is read again after its last row.
4. **Nothing else changes:** only the step assigns due work; a due time is the earliest
   time; the deadline and the expiry; the pace; the choice of the consumer; one transaction
   and one lock for each step.

Why the order of the due times is correct for the story: it is the order in which the
service gets the work when there is no downtime. An event that was due on Wednesday then
comes before an event that was due on Friday, also when it was published later.

## Options

| Option                                                   | Cost of one read                        | Change                                | Result     |
| -------------------------------------------------------- | --------------------------------------- | ------------------------------------- | ---------- |
| A. Order of the due times, read from the due index       | 100 rows                                | One function, no new structure        | **Chosen** |
| B. Keep the order of the event IDs, with a ripe mark     | 100 rows, and one mark for each due row | A system event, a column, two indexes | Not chosen |
| C. Keep the order, with an index in the order of the IDs | 100 rows and each older row not yet due | One index                             | Rejected   |
| D. Keep the order, and keep a position between steps     | 100 rows                                | State outside the events              | Rejected   |

- **B** marks each row when its due time passes, with a new system event, and then reads
  the marked rows in the order of the event IDs. To keep the lock below 750 ms the step
  marks at most some thousand rows, so during a backlog the order is that of an earlier
  clock. It costs one more write for each due row, and about three times the work of A.
- **C** was rejected in audit A1 of RFC 0035: the read grows with the work that is not due.
- **D** misses a row that enters before the position, for example recovered work.

## Design

- **New function `consumer_queues_next_due`** (lineage): the next batch of due work of one
  group at a clock, after a due time and an event ID. It has the group as an equality, the
  order `(due time, event ID)`, a row comparison for the start, and `LIMIT`. Sorting is
  off in the function, as in `consumer_queues_next_waiting` (RFC 0036, OL1). So the only
  plan is a scan of `consumer_queues_due` that stops at the limit or at the clock.
- **`consumer_queues_assign_waiting`** keeps its batch of 100. It also keeps the due time
  of each row of the batch. Between the oldest waiting row and the next due row it takes
  the one with the earlier time: the due time, or the time of the event ID.
- **No index changes, no table changes, no new event.** `consumer_queues_due` has the
  order already.
- **The second and third read** with 100 and 200 consumers stay. Each one now costs about
  100 rows, so no code removes them.

Limits that remain:

- A read passes the index entries of rows that the drain assigned, until PostgreSQL marks
  them dead or VACUUM removes their pages. The benchmark measured it: see "Result".
- A step still expires all rows past their deadline in one transaction. This is
  intentional (see "Mass expiry").

## Mass expiry

The developer decided this on 2026-12-14 ([issue #6](https://github.com/superhero/eventlog/issues/6)):

- A consumer group with thousands of expired queued events is an exceptional incident, not
  ordinary pacer work.
- The step expires all of them in one transaction, under the lock of the consumer group.
  The longer lock is intentional: no new work of the group comes between parts of the
  cleanup. The lock is on the consumer group, not on the system.
- No batch limit, and no split of the expiry across transactions. A split adds
  intermediate states, more locks and more concurrency, and no measured benefit.
- The 750 ms target applies to the ordinary steps. It does not apply to a mass expiry. The
  benchmark below did not measure an expiry, so its limits and results do not change.
- Measure again only when operation shows a real problem.

## Benchmark (limits set 2026-12-13, before the run)

`make bench-micro STEP=due-read` compares the read before this RFC (`old`) and the new read
(`new`) in one run, in one server, on the reserved CPUs of sds-01 (RFC 0061). It uses the
harness of the drain (RFC 0035, part A, with changes 10 to 13): the pacer is paused, and
each call of the step has a new session. For `old`, the harness installs the function of
commit `1dd2da1` before the drain. The designs alternate in each cell.

| D (due rows) | k (free consumers) | Designs  | Repeats of each design | Order                   |
| ------------ | ------------------ | -------- | ---------------------- | ----------------------- |
| 1,000        | 1, 10, 100, 200    | old, new | 3                      | old new new old old new |
| 10,000       | 1, 10, 100, 200    | old, new | 2                      | old new new old         |
| 100,000      | 10, 100            | old, new | 1                      | old new                 |
| 100,000      | 1                  | new      | 1                      | new                     |
| 1,000,000    | 100                | old, new | 10 steps only          | old new                 |

The cells run in the order of the table. Cell 100000x1 runs before the cell of 1,000,000
rows, so the files of that cell do not change its time.

- **Name of the groups:** the run starts with one drain of a group whose name sorts last
  (`zz-sentinel`, from change 14 of RFC 0035, which was rejected there for the old read).
  The name of a group changed the noise control by about 1 % (RFC 0035, diagnostic). The two
  designs of a cell have the same name pattern, so this bias cannot change their comparison.
- **Reads** are the entries read through `consumer_queues_due` and
  `consumer_queues_unassigned` in a repeat, for each step. They do not depend on the time.
- **Self-checks:** each due row is assigned once and finished; the order is that of the
  design (event IDs for `old`, due times for `new`); a drain takes ceil(D/k) steps.

Validity (the limits of SOP 0006 and of RFC 0035 do not change):

| Check         | Valid when                                                                                            |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| Host          | The state of RFC 0061: CPUs 4-6 in `bench.slice`, load below 8 at the start, no environment problem.  |
| Noise control | Cell 1000x10 with `new`, 5 times as reference and 5 times as control: median ratio from 0.98 to 1.02. |
| Drift         | The same cell 3 times after the cells: end over start from 0.90 to 1.10.                              |
| Repeats       | In a cell and design with 3 repeats, (max − min) / median of the drain time is at most 10 %.          |
| Complete      | Each self-check passes, or the run fails.                                                             |

The noise control, the drift and the repeats judge the times only. The reads and the plans
are judged also when a time check fails.

The assumption is verified when all of these hold:

| #   | Measure                                                                     | Limit                                                                 |
| --- | --------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1   | Plan of the new read, custom and generic, at each D                         | `consumer_queues_due`, no sort, 0 rows removed, at most 100 rows read |
| 2   | Scans of `consumer_queues_unassigned` in a repeat of `new`                  | 0                                                                     |
| 3   | Reads for each step of `new`, 100,000 rows over 1,000 rows, k = 10, 100     | at most 2.0                                                           |
| 4   | Reads for each step of `new`, 10,000 rows over 1,000 rows, each k           | at most 2.0                                                           |
| 5   | Reads for each step of `new`, each cell                                     | at most 1,500                                                         |
| 6   | Drain time of `new` over `old`, 100000x10                                   | at most 0.80                                                          |
| 7   | Drain time of `new` over `old`, 100000x100                                  | at most 0.95                                                          |
| 8   | Drain time of `new`, 100000x1                                               | at most 400 s (`old`: 998 s on 2026-12-13)                            |
| 9   | Drain time of `new` at 100,000 rows over 100 times cell 1000×k, k = 10, 100 | at most 1.10                                                          |
| 10  | The same, k = 1                                                             | at most 1.15                                                          |
| 11  | Longest step of `new`, each cell                                            | at most 750 ms                                                        |
| 12  | Median step of `new` at 1000000x100 over the median step at 1000x100        | at most 2.0                                                           |
| 13  | Drain time of `new` over `old`, each cell of 1,000 rows                     | at most 1.05                                                          |

Expected, recorded and not judged: the reads of `old` for each step near D/2 for each read;
100000x10 near 0.68; 100000x100 near 0.89; 100000x1 near 290 s; the longest step at
1000000x100 below 300 ms.

If a limit of 1 to 5 or 11 fails, the assumption is not verified, and the developer
decides. If only a time limit fails in a valid run, the RFC records it, and the developer
decides. A run that is not valid for its times runs again once.

**Smoke, not a result:** `CELLS=1000x1,1000x10`, one time. Its gate, all of these: exit 0,
and the step ended; each self-check passed; `environment.problems` is `[]`; the noise
control is from 0.98 to 1.02; the drift is from 0.90 to 1.10; and limits 1, 2 and 11 pass for
both cells. If the gate fails, the measured run does not start, and the developer decides.

## Result (2026-12-14)

Smoke (`micro/due-read-smoke-1.json`) and run 1 (`micro/due-read-2026-12-13-1.json`), sds-01,
commit `8f90943`, reserved CPUs 4-6 in `bench.slice` (RFC 0061). The CPUs were back at 0-15
after the run, read back.

- **Smoke:** it passed its gate. Noise control 1.0013, drift 1.0017. Limits 1, 2 and 11 passed
  for both cells.
- **Run 1 is valid:** exit 0, each self-check passed, `environment.problems` is `[]`, no cell
  was skipped, and no drain stopped at its cap. Noise control 1.0072, drift 1.0296, and the
  spread of each cell with 3 repeats is at most 3.8 %.
- **Each of the 13 limits holds.** So the assumption is verified.

| #   | Measure                                             | Limit          | Result                        |
| --- | --------------------------------------------------- | -------------- | ----------------------------- |
| 1   | Plan of the new read, custom and generic, at each D | see above      | holds in each cell            |
| 2   | Scans of `consumer_queues_unassigned`, `new`        | 0              | 0 in each cell                |
| 3   | Reads for each step, 100,000 over 1,000 rows        | at most 2.0    | 1.25 (k = 10), 1.24 (k = 100) |
| 4   | Reads for each step, 10,000 over 1,000 rows         | at most 2.0    | 1.10 to 1.34                  |
| 5   | Reads for each step, each cell                      | at most 1,500  | 267 to 754                    |
| 6   | Drain time, `new` over `old`, 100000x10             | at most 0.80   | 0.69                          |
| 7   | Drain time, `new` over `old`, 100000x100            | at most 0.95   | 0.93                          |
| 8   | Drain time of `new`, 100000x1                       | at most 400 s  | 296.7 s                       |
| 9   | 100,000 rows over 100 times 1,000 rows, k = 10, 100 | at most 1.10   | 1.05, 1.03                    |
| 10  | The same, k = 1                                     | at most 1.15   | 1.14                          |
| 11  | Longest step of `new`                               | at most 750 ms | 30 to 377 ms                  |
| 12  | Median step, 1000000x100 over 1000x100              | at most 2.0    | 1.41                          |
| 13  | Drain time, `new` over `old`, cells of 1,000 rows   | at most 1.05   | 0.94 to 1.01                  |

**The drain, old and new read.** Times in seconds. "Reads" is the index entries read for each
step (median).

| Cell        | Drain, old | Drain, new | Reads, old | Reads, new | Median step, old | Median step, new |
| ----------- | ---------- | ---------- | ---------- | ---------- | ---------------- | ---------------- |
| 1000x1      | 2.78       | 2.60       | 652        | 266        | 1.5 ms           | 1.3 ms           |
| 1000x10     | 1.47       | 1.43       | 801        | 347        | 6.2 ms           | 6.0 ms           |
| 1000x100    | 1.78       | 1.80       | 1,290      | 460        | 93 ms            | 96 ms            |
| 1000x200    | 2.18       | 2.19       | 1,780      | 560        | 261 ms           | 257 ms           |
| 10000x1     | 38.99      | 25.33      | 15,128     | 293        | 2.7 ms           | 1.3 ms           |
| 10000x10    | 15.65      | 14.67      | 15,303     | 441        | 7.4 ms           | 6.2 ms           |
| 10000x100   | 19.00      | 18.90      | 15,349     | 572        | 112 ms           | 112 ms           |
| 10000x200   | 22.90      | 23.33      | 20,442     | 752        | 305 ms           | 312 ms           |
| 100000x10   | 218.09     | 149.91     | 60,248     | 434        | 13.5 ms          | 6.6 ms           |
| 100000x100  | 200.68     | 186.38     | 109,570    | 571        | 121 ms           | 107 ms           |
| 100000x1    | 998 (1)    | 296.74     | none       | 267        | none             | 1.7 ms           |
| 1000000x100 | 10 steps   | 10 steps   | 1,506,240  | 430        | 504 ms           | 136 ms           |

(1) RFC 0035, run A6 of 2026-12-13. The old read did not run at 100000x1 in this run.

- **The reads do not grow with D.** With the old read they grow with D: 15,000 at 10,000 rows,
  60,000 to 110,000 at 100,000 rows and 1.5 million at 1,000,000 rows. With the new read they
  stay from 267 to 754 at each D.
- **The drain time:** with 10 and 100 consumers it is linear in D within 5 % (limit 9). With
  one consumer, 100,000 rows drain in 297 s, against 998 s. That is 14 % above linear (limit
  10: 1.14 against 1.15, with one repeat). With 10 consumers the drain takes 31 % less time.
  With 100 consumers it takes 7 % less, because there the read was a small part of the step:
  the step time fell from 121.9 s to 107.2 s.
- **A small D² part remains with one consumer.** Inside the drain of 100000x1 the median step
  rises from 1.39 ms to 1.80 ms. The read passes the index entries and pages of the rows that
  the drain assigned, as "Limits that remain" says, and autovacuum is off in this benchmark.
  This is about 34 s of the 297 s, against about 720 s with the old read. It grows with D. With
  autovacuum on it is not measured.
- **The lock hold:** the median step at 1,000,000 rows and 100 consumers is 136 ms, against
  504 ms. The longest step of the new read in the run is 377 ms, at 10000x200.
- **The predictions held:** 100000x10 0.69 (predicted 0.68), 100000x100 0.93 (0.89), 100000x1
  297 s (290 s), the longest step at 1000000x100 205 ms (below 300 ms).
- **Small cells:** at 1,000 rows the two reads take the same time, from 0.94 to 1.01.
- The new read passes about 170 to 450 index entries for each step more than the rows that
  it returns (100 for each read). These are entries of rows that the drain assigned. Their
  count for each step does not grow with D.
- The database was at its memory limit of 1 GiB, as in each run of RFC 0035.

**The developer accepted the result on 2026-12-14**, and asked for the diagnostic below.

## Diagnostic: autovacuum and the D² part with one consumer (set 2026-12-14, before the run)

The question: does autovacuum remove the D² part that remains with one consumer? The
benchmark turns autovacuum off for the tables of the drain, so the dead index entries of
the assigned rows stay. A real server has autovacuum on, with its default settings.

- **Change, for this diagnostic only:** the step `due-read-vacuum` is `due-read` with
  autovacuum on for `consumer_queues`. Each other table of the drain keeps autovacuum off.
  The report records `autovacuum_count` of `consumer_queues` in each repeat.
- **Run:** one run, `CELLS=100000x1` (new read only, 1 repeat), in the state of run 1
  (reserved CPUs 4-6 in `bench.slice`), report `micro/due-read-vacuum-1.json`.
- **A run counts** when it ends with exit 0, each self-check passes, `environment.problems` is
  `[]`, and the noise control and the drift are in their limits. A run that does not count
  runs again once.
- **Measures**, from the step times of the drain: the median step of the last tenth of the
  drain over the median step of the first tenth (run 1: 1.80 / 1.39 = 1.29), the drain time,
  and the value of limit 10 (run 1: 1.14).
- **Autovacuum removes the D² part** when autovacuum ran on `consumer_queues` in the drain, the
  ratio of the tenths is at most 1.10, and the value of limit 10 is at most 1.05.
- **Autovacuum reduces it** when autovacuum ran, and the ratio of the tenths is less than 1.29
  but more than 1.10.
- **Each other result:** autovacuum does not help in this drain, for example when it did not
  run before the end of the drain. The RFC records it.
- No limit of RFC 0062 changes. Run 1 stays the result.

### Result of the diagnostic (2026-12-14)

Report `micro/due-read-vacuum-1.json`, sds-01, commit `a395fff`, reserved CPUs 4-6 in
`bench.slice`. The CPUs were back at 0-15 after the run, read back. The run counts: exit 0,
each self-check passed, `environment.problems` is `[]`, noise control 0.9914, drift 1.0255.

| Measure                                         | Run 1, autovacuum off | Diagnostic, autovacuum on |
| ----------------------------------------------- | --------------------- | ------------------------- |
| Autovacuum runs on `consumer_queues` in the run | none                  | 3                         |
| Median step, first tenth of the drain           | 1.39 ms               | 1.39 ms                   |
| Median step, last tenth of the drain            | 1.80 ms               | 1.49 ms                   |
| Ratio of the tenths                             | 1.29                  | 1.07                      |
| Drain time                                      | 296.7 s               | 285.8 s                   |
| Step time / consumer time                       | 175.4 s / 120.9 s     | 159.3 s / 125.9 s         |
| Reads for each step                             | 267                   | 273                       |
| Longest step                                    | 74.9 ms               | 33.4 ms                   |
| Value of limit 10                               | 1.14                  | 1.10 (1)                  |

(1) The diagnostic ran no cell of 1,000 rows, so the report gives no value for limit 10. This
value uses cell 1000x1 of run 1 (2.60 s), so it compares two runs.

**By the rule set before the run, the result is "each other result".** Autovacuum ran, and the
ratio of the tenths is 1.07, at most 1.10. But the value of limit 10 is 1.10, above 1.05. So
the result is not "removes". The rule for "reduces" needs a ratio above 1.10, so the result is
not "reduces" either. The rule has a gap there. It does not change after the run. The text
of "each other result" says that autovacuum does not help. This run does not show that: the
ratio of the tenths fell from 1.29 to 1.07.

What the run shows, not judged:

- With autovacuum on, the step time stays almost flat in the drain: 1.39 ms to 1.49 ms,
  against 1.39 ms to 1.80 ms with autovacuum off. The step time of the drain fell by 16 s.
- The drain time fell only by 11 s, because the consumer time rose by 5 s.
- The rest of the gap to linear is in the consumer time (125.9 s against 118.1 s for 100
  times cell 1000x1) and in a step time of about 1.6 ms against 1.4 ms at 1,000 rows.
- In this one drain, with the default autovacuum on `consumer_queues` only, the D² part of
  the step time was small. One repeat of one cell does not show this for a server with
  autovacuum on for all tables.
