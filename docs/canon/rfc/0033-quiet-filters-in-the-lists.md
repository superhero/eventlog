# RFC 0033: Quiet filters in the lists

2026-11-23 · Developer and Claude Code · Outcome: accepted and built: range filters,
sorting off, group, composite and consumers indexes

From RFC 0021: "a subject or group filter still reads the time
index and removes the other rows. A quiet subject or group among busy ones reads more rows
than it returns."

## Problem

- Each list has a time index, and an index for each filter: for example
  `consumer_queues_ongoing` (time) and `consumer_queues_ongoing_subject` (subject, time).
- With a filter and a `LIMIT`, PostgreSQL can read the time index, and remove the rows that
  do not match. It expects to find enough matches early. For a quiet subject or group,
  it reads all unfinished rows to find few or none.
- The filter index gives the same order, and reads only the matches. But the planner does
  not always choose it.

## Why the planner can choose wrong

- The lists run with `EXECUTE ... USING`, so each call is planned with its values.
- The planner estimates how many rows match a subject from the statistics of the whole
  table. The lists read only the unfinished rows. A subject with much finalized history,
  but few unfinished rows, gets a high estimate. Then the time index looks cheaper.

## Not measured

The benchmark has one subject (`capacity-0`) and one group for each read workload. So the
filter matches all rows, and the time index is the right choice there. The problem is
known from the plans, not from a measurement.

## Proposal

1. **Measure first.** New read workloads in `qa/capacity-core.js`: ten subjects and ten
   groups. Nine of them are busy, with many finalized and unfinished rows. One is quiet,
   with much finalized history but few unfinished rows. Each read filters by the quiet one.
   Report the read rate, p95 and the plan.
2. **Then fix the query.** For each filter, the list orders by the filter column first, and
   writes the filter as a range (`>= $1 AND <= $1`), not as `= $1`.
   - With `= $1`, PostgreSQL removes the column from the order, because it is constant.
     Then the time index also gives the order.
   - With the range, only the filter index gives the order without a sort. The time index
     would need a sort of all matches, so the planner does not choose it.
   - The rows and their order do not change.
3. **Pin the plan in a test.** A pgTAP test plans each list with a quiet filter at a
   realistic size, as for `consumers_online` (RFC 0027). It asserts the filter index.
4. **Apply to all four lists:** ongoing, unconfirmed, unassigned, and dead letters (RFC 0029).
5. **Measure again,** isolated and overall (ADR A09). The busy filter must not become
   slower.

## Other options

| Option              | Problem                                                             |
| ------------------- | ------------------------------------------------------------------- |
| `pg_hint_plan`      | An extension in `shared_preload_libraries`, only to choose an index |
| Drop the time index | The list without a filter then needs a sort of all unfinished rows  |
| Extended statistics | They describe the whole table, not the unfinished rows              |

## Build plan

| #   | Where                                   | Change                                                         |
| --- | --------------------------------------- | -------------------------------------------------------------- |
| 1   | `qa/capacity-core.js`, `qa/capacity.js` | The quiet-filter workloads and their seed. Run them: baseline. |
| 2   | `lineage/0033`, `0042`, `0046`, `0073`  | Order by the filter column, and the range filter.              |
| 3   | `tests/pgtap/`                          | The plan tests. The existing list tests must still pass.       |
| 4   | Run the workloads again                 | Compare with the baseline (SOP 0006, A-B-A).                   |
| 5   | `tests/event-capacity.feature`          | The new workloads. RFC 0021 already refers here.               |

Steps 1 and 4 need Docker and a quiet machine.

## Review

RFC 0036 found open design issues (QF1–QF5). For example, no index gives the new order for
a group filter alone, and a plan test can check only a copy of the query. QF5 proposes
extended statistics instead, with no query change. They need a decision before the build.

## Measured problem (2026-11-28)

Workloads `<list>-read-quiet-1000000-unfinished-100000`: ten subjects, each with its own
group. The quiet one has half of the history and 10 unfinished rows. The rows are written in
event order. Reports: `.agents/benchmarks/capacity/rfc0033-*.json`.

| Filter                 | Index                     | Estimated rows | Actual rows | Buffers     | Rows removed |
| ---------------------- | ------------------------- | -------------- | ----------- | ----------- | ------------ |
| Quiet subject or group | time index, with a Filter | 24,000–47,000  | 5           | about 3,000 | 49,995       |
| Busy subject           | subject index             | 2,700–5,300    | 100         | about 55    | 0            |

- `EXECUTE ... USING` plans with the values. The estimate is the value's share of the whole
  history, so a value with much history always gets the time index.
- The group filter has no index that gives the order, also today (QF1).
- Extended statistics (QF5) do not help, on expressions or on columns. ANALYZE samples
  about 30,000 rows and never sees the 10 rows. Rejected.
- At 0.5 CPU, each quiet window uses the whole CPU quota, so p95 shows throttling. Judge on
  buffers, rows removed and the time of one read alone (ADR A09).

## Test plan (2026-11-28, developer)

Reviewed by fable. Option D is not a mechanism of its own: SQL cannot name an index. Each
variant is applied to the cloned run database only (`VARIANT=` in `make bench`), so the
lineage changes only for an accepted design.

| Phase | Variant                | Change                                                                                                                 |
| ----- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 0     | —                      | Harness: time of one read alone (median of 21), combined filters, variants, a CPU-quota flag, a 100,000-row quiet seed |
| 1     | `lists-range`          | Option C for the subject filter, and for group + consumer                                                              |
| 2     | `lists-range-sort-off` | Phase 1 and `SET enable_sort = off` on the four lists                                                                  |
| 3     | `lists-group-index`    | Phase 2 and an index on (group, time, event) for three lists                                                           |
| 4     | —                      | Combined filters, from the phase 3 data                                                                                |
| 5     | —                      | The accepted design in the lineage, then `PROFILE=capacity`                                                            |

Decisions: a consumer filter without a group is kept, and its cost is documented. A subject
with a group or a consumer reads the subject index. A group with a consumer reads the
consumer index.

Limits, set before the runs (SOP 0006):

- **Phase 1:** a quiet subject reads its subject index, with 0 rows removed and at most 10
  buffers, and its median time is at most that of the busy subject. A busy subject reads at
  most 60 buffers, with a median within the range of `lists-previous`. Unfiltered and
  consumer reads keep their plans. Rejected if a plan has a Sort.
- **Phase 2:** every plan is the same as in phase 1, at 1,000,000 and at 100,000 rows, and
  with `random_page_cost = 1.1`. Medians within the range of phase 1.
- **Phase 3:** a quiet group reads the group index, with 0 rows removed and at most 10
  buffers. A busy group reads at most 60 buffers. Each write workload's events per second
  and CPU per event are within the min–max of the three repetitions without the index.
  Rejected if two of three repetitions are outside, or the step costs more than 5 % in the
  microbenchmark.
- **Phase 4:** subject and group, and subject, group and consumer, read at most 10 buffers.
  A busy subject with a quiet group is bounded by the subject's rows.

## Phase 3 result (2026-11-28)

- Reads pass. A quiet group reads the group index: 4 buffers and 0 rows removed, against
  about 3,000 buffers. A busy group reads 53–55 buffers and 0 rows removed.
- Writes fail the limit as written. In 8 of 15 cells, two or more repetitions are outside
  the range without the index. On the worse side only, 4 of 15 cells fail.
- The limit cannot tell two equal designs apart. A new repetition falls outside the range of
  three others with a probability of 1/2. Outside repetitions: 13 worse, 12 better.
- The microbenchmark was not run. The run is not scored again with the new limits.

Reviewed by fable. New limits, set before the next runs (SOP 0006):

- **Phase 3, step (primary, ADR A09):** `make bench-micro` runs one queue row through
  assign, confirm and finalize, and one through assign, confirm and dead letter, with and
  without the three group indexes. The rounds alternate. Accepted if the median ratio with
  over without is at most 1.05, and its p75 at most 1.10.
- **Phase 3, writes (secondary):** the same capacity write run. For each cell, the median
  CPU per event of the three repetitions with the indexes against the three without.
  Accepted if at least 12 of 15 cells are within +5 %, and no cell is more than 10 % worse.
  Throughput is not scored, because on a saturated quota it follows the CPU.

## Phase 3 step result (2026-11-28)

| Run | Round                                      | Median ratio | p25–p75   | Valid                                                            |
| --- | ------------------------------------------ | ------------ | --------- | ---------------------------------------------------------------- |
| 1   | 25 pairs of rows                           | 1.21         | 0.76–1.52 | No: a round of 30 ms fits a quota period or waits for the next   |
| 2   | 250 pairs                                  | 1.05         | 0.99–1.11 | No: each `with` round starts after `CREATE INDEX` used the quota |
| 3   | 250 pairs, a 0.3 s pause before each round | 1.067        | 0.97–1.10 | Yes                                                              |

- Each harness fix was made before the next run. Run 3 stands, as decided before it ran.
- The group indexes cost about 7 % on a lifecycle step (3,000 µs). Rejected: the limit is
  1.05. The capacity write run is not repeated, because the step decides.
- The design is `lists-range-sort-off`. A quiet group still reads the time index with a
  Filter, about 3,000 buffers. This is the documented cost of a group filter (QF1).

## Phase 4 result (2026-11-28)

From the phase 3 run, design `lists-range-sort-off`, three repetitions. Passes.

| Filter                            | Index    | Buffers     | Rows removed              |
| --------------------------------- | -------- | ----------- | ------------------------- |
| Quiet subject and group           | subject  | 4           | 0                         |
| Quiet subject, group and consumer | consumer | 4           | 0                         |
| Busy subject, quiet group         | subject  | 2,600–2,900 | 5,555, the subject's rows |

## Phase 5 result (2026-11-28)

The design is in `lineage/0043`, `0052`, `0056` and `0083` (numbers of 2026-11-29),
changed in place (ADR A03).

- `PROFILE=capacity` ran 39 of 40 workloads, with the plans of phases 1–4. The last
  workload failed: a confirmation took more than the 2 s client timeout. 6 of 24 quiet
  windows had timeouts, while the host load from other sessions was 5–12.
- A-B-A on the four quiet 100,000-row workloads, the lineage against the phase 3 variant:
  0 timeouts in 108 windows, and the same plans. The host load was about 2.5. The
  timeouts came from the host, not from the design.
- A consumer filter alone in the ongoing list reads the time index: 3,066 buffers at
  1,000,000 rows, as with `lists-previous`. This is the documented cost of that filter.

## Group indexes, each alone (limits set 2026-11-28, before the run)

The phase 3 step sent half of the rows to a dead letter, which is rare in production. Two
new steps, in `make bench-micro`, with the same rounds and the 0.3 s pause:

- **Normal step:** publish, confirm, finalize. Designs: no group index, all three, and
  each index alone (ongoing, unconfirmed, dead letters).
- **Dead-letter step:** publish, confirm, dead letter. Designs: no group index, and the
  dead-letter index alone.

An index is accepted if, in each step that it is in, the median ratio against no group
index is at most 1.05 and the p75 at most 1.10. All three together are judged the same
way, in the normal step.

First run (2026-11-28): not valid. The dead-letter index in the normal step gets no
entries, but costs 6 % (median 1.059, p75 1.28). All three cost the same as one. Only the
design without an index ran no DDL before its round. Each design failed the limits.

Second run, set before it runs. The limits stay the same.

- The design without a group index creates and drops an index on `consumer_queues` whose
  predicate is never true. So every design runs the same DDL before its round.
- 600 rows in each round, against 250.
- The run is valid only if the dead-letter index in the normal step, the control, has a
  median ratio from 0.98 to 1.02. If it is outside, no index is accepted from this run.

Second run result (2026-11-28): valid, the control is at 1.008. Host load 1.2–1.7.

| Step        | Design                 | Median ratio | p25–p75   | Limit |
| ----------- | ---------------------- | ------------ | --------- | ----- |
| Normal      | all three              | 1.003        | 0.98–1.08 | Pass  |
| Normal      | ongoing                | 1.007        | 0.98–1.03 | Pass  |
| Normal      | unconfirmed            | 1.013        | 0.98–1.07 | Pass  |
| Normal      | dead letters (control) | 1.008        | 0.97–1.04 | Pass  |
| Dead letter | dead letters           | 1.001        | 0.96–1.07 | Pass  |

- Without the same DDL in every design, the harness gave the design without an index an
  advantage of about 6 %. The phase 3 step had a similar imbalance, so its 7 % is not a
  reliable cost of the indexes.
- With the same DDL, the three group indexes cost less than the noise, about 1 %.

## Group indexes in the lineage (2026-11-28)

The indexes are `lineage/0105`–`0107` (numbers of 2026-11-29). A group filter alone is a
range that leads the order.

- Eight quiet workloads, 100,000 and 1,000,000 rows: a quiet group reads its group index,
  3–5 buffers, 0 rows removed. A busy group reads 49–56 buffers, 0 rows removed.
- Microbenchmark, the same design: the control is at 1.009, valid. All three indexes 0.978,
  p75 1.022. Each index alone 0.993–1.010, p75 at most 1.087. All pass.
- The rejection in "Phase 3 step result" is replaced by this result.

Open, from a code review:

- A consumer filter alone in the ongoing list reads the time index, about 3,000 buffers,
  also with sorting on. A read for each of the consumer's groups, on the group-and-consumer
  index, could give the order with sorting off in all three lists.
- A busy subject with a quiet group reads the subject index, about 2,900 buffers. With
  sorting off, the group index with a small sort cannot be chosen.

## A consumer filter alone, for each group (limits set 2026-11-28, before the run)

Design: the consumer's groups come from `consumers`. For each group, a LATERAL read of the
group-and-consumer index gives the first rows in order, and one Sort merges them. Every plan
then has a Sort, so sorting stays off, and the `set_config` line goes from three lists.

A-B-A on the eight quiet workloads: A is `main` (`e505a76`), B is this design. Accepted if,
in the ongoing, unconfirmed and dead-letter lists, at both sizes:

- A quiet consumer alone reads at most 20 buffers, with 0 rows removed, and not the time
  index.
- Its median is at most that of A for unconfirmed and dead letters.
- Every other filter keeps the plan and buffers of A.

Result (2026-11-28): fails as written. Buffers 10–12 against 45–3,066, no time index, and
medians 0.007–0.010 ms against 0.02–2.6 ms. But each plan removes 29 rows. They come from
a scan of `consumers`, which keeps a row for each connection that ever registered, so this
scan grows without end. The queue part reads 4 buffers and removes 0 rows.

## Next design (limits set 2026-11-28, before the run)

B2 is B with two changes, measured together because they change different filters:

- An index on `consumers (consumer_id)`, so the consumer lookup does not grow with history.
  It changes no column on the write path, so updates of `consumers` stay HOT.
- Fable's design for subject and group together: an equality on the subject, a range on
  the group, and a composite index `(event_subject, consumer_group_name, <time>, event_id)`
  for each list.

A-B-A on the eight quiet workloads, A is `main` (`e505a76`). Accepted if, at both sizes:

- Consumer alone: at most 20 buffers, 0 queue rows removed, not the time index, and the
  consumer lookup reads at most 2 buffers. The seed has 30 consumers, so PostgreSQL can
  still scan the table. The index only bounds the lookup when `consumers` is large.
- Subject and group: busy or quiet subject with a quiet group, at most 10 buffers and 0
  rows removed. Busy subject with a busy group, at most 60 buffers and 0 rows removed.
- No Sort, except the merge Sort of a consumer alone. Every other filter keeps its plan.

Writes, `make bench-micro`, the same protocol as the group indexes: the four composite
indexes against none, median at most 1.05 and p75 at most 1.10, in both steps. The control
must be from 0.98 to 1.02.

Result of B2 (2026-11-28): fails one limit. A-B-A without timeouts.

| Filter                             | A (`main`)                    | B2                                         |
| ---------------------------------- | ----------------------------- | ------------------------------------------ |
| Consumer alone                     | 45–3,066 buffers              | 10–12, the lookup 1 buffer                 |
| Busy or quiet subject, quiet group | 2,600–2,900 at 1,000,000 rows | 2–5                                        |
| Busy subject and group             | not measured                  | 4–56, 0 removed                            |
| Unassigned, subject alone          | subject index, 3–51           | composite index and Incremental Sort, 6–87 |

The microbenchmark is valid (control 0.988). The composite indexes: 0.956 in the normal
step, 1.000 in the dead-letter step, p75 at most 1.043. Pass.

`enable_sort = off` does not turn off an Incremental Sort, which has its own setting. The
composite index starts with the subject, so it gives part of the order.

B3, set before the run: B2 with `SET enable_incremental_sort = off` on the four lists. The
same limits. Plans repeat exactly (SOP 0006), so only B3 runs, against the A runs above.

Result of B3 (2026-11-28): passes. The unassigned list with a subject alone reads its
subject index again, 3–51 buffers, as in A. Every other plan is the same as in B2. No Sort
remains except the merge Sort of a consumer alone. No timeouts.

## random_page_cost (limit set 2026-11-28, before the run)

The benchmarks run at 4, the PostgreSQL and RDS default. The final design has not run at
1.1, a common value for SSD storage. `PLANS_ONLY=1` on the eight quiet workloads, at 4 and
at 1.1: accepted if every filter has the same index, Sort and buffers at both values.

Result: passes. All 80 filters of the eight workloads have the same index, Sort and
buffers at 4 and at 1.1. Both runs took 11 seconds together.

## DL8: one filter helper (limits set 2026-11-28, before the run)

RFC 0036 DL8. The four lists get their filters, order and source from
`consumer_queue_list_filters`. The query text must stay the same, so the plans must too.
`PLANS_ONLY=1` on the eight quiet workloads, A (`main`) and B (the helper). Accepted if
every filter keeps the index, Sort and buffers of A, and the median of each filter is at
most the median of A plus 10 % or plus 0.005 ms, whichever is larger.

Result (2026-11-28): passes with B3. A ran twice, on `main`, to show the spread.

| Run   | Call of the helper | Plans (80 filters) | Over the time limit            | Sum of medians  |
| ----- | ------------------ | ------------------ | ------------------------------ | --------------- |
| A, A2 | none, inline       | –                  | –                              | 0.809, 0.778 ms |
| B, B2 | `SELECT ... INTO`  | same as A          | 1–3 filters, by 0.001–0.003 ms | 0.916, 0.901 ms |
| B3    | assignment         | same as A          | none                           | 0.814 ms        |

The query text is the same in all runs, so the plans are too. B was slower in every run.
`SELECT ... INTO` runs the call as a query, and auto_explain also explains it. An
assignment is a simple expression and needs no query. B3 is in the lineage. A pgTAP run
compared the text of each list, old and new, for every filter combination: 28 of 28 are
the same.
