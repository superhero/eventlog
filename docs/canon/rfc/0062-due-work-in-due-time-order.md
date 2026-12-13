# RFC 0062: Due work in the order of the due times

2026-12-13 · Developer and Claude Code · Outcome: the developer chose the order of the due
times on 2026-12-13. Built; the benchmark is open.

Follows RFC 0035 ("Result of the measured runs", "Result of part A after change 13") and
RFC 0036 (OL4).

## The story

As a service that consumes events from eventlog, I want the work that became due during
downtime to reach me soon after a restart, so that my service recovers by itself, and new
work does not wait behind the backlog.

Accepted when: the drain finishes without help, no pacer step holds the lock of its
consumer group for more than 750 ms, and the drain time does not grow as D².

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
  them dead or VACUUM removes their pages. This cost is small, and the benchmark records it.
- A step still expires all rows past their deadline in one transaction. A backlog with
  many passed deadlines can hold the lock for more than 750 ms. This is a backlog item.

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
