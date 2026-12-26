# RFC 0069: Lifecycle measurements and backpressure limits

2026-12-22 · Developer and Claude Code · Outcome: measurements built (issue #24); the
backpressure limits decided (2026-12-24) and built (2026-12-26) by Claude Code (issues #25 and #26),
and their benchmark is open

## Job

- **[Issue #24](https://github.com/superhero/eventlog/issues/24):** measure the assignments,
  the confirmations and the finalizations of each consumer group: their counts, rates and
  peaks in one rolling window, and the time between the stages of each delivery attempt.
- **[Issue #25](https://github.com/superhero/eventlog/issues/25):** name the gate of today,
  and support a gate on finalization.
- **[Issue #26](https://github.com/superhero/eventlog/issues/26):** combine the backpressure
  limits with the pace of the assignments.
- The issues use "acknowledgement (ACK)". In the model it is the confirmation: the event
  `event confirmed` (handbook, chapter 5, "Confirm and finalize"). This RFC uses
  "confirmation", and says ACK only where it quotes the issues.

## Measurements (issue #24)

Claude Code decided these definitions. The issue asks to document the choices, not to get a
decision, so the build did not wait for the developer.

- **Source.** The report reads the coordination events in the log, not the queue rows. A
  recovery clears the times of the queue row (`lineage/0178`), and the row keeps only the last
  assignment. The log keeps each event:
  - an assignment is an `event queued` that names a consumer for the group, or an
    `event assigned`
  - `event confirmed` and `event finalized`
  - the ends of an attempt: `event released`, `event recovered` and `event dead-lettered`
- **No new event and no new column.** Each change of an assignment is an event already.
- **Time.** The time of a stage is the time of its event ID: the database clock after the
  group lock and before the commit, cut to the millisecond. It is not the commit time, the
  arrival of a notification or the start of the work. In one consumer group the event ID order
  is the commit order (SOP 0002), so the pairs use the event ID order, not the time.
- **Group name.** `event confirmed` and `event finalized` carry the spelling of the caller.
  The report normalizes it as the queue does.
- **Delivery attempt.** Each assignment starts a delivery attempt of the queued event in its
  group. A confirmation or a finalization belongs to the open attempt only when the consumer
  is the same and that stage is not set. A finalization, a release, a recovery or a dead letter
  ends the attempt. Thus no time pairs two attempts. A delivery attempt is not the
  "attempt number" of the ubiquitous language, which counts recoveries only: a release keeps
  that number.
- **Unpaired.** A stage with no open attempt is unpaired, and the report counts it apart. An
  example is the recovery of a queue row that a benchmark seed wrote with no coordination
  event.
- **Period and window.** The three stages use one period `[from, to)` and one window
  `[t, t + seconds)`, the seconds of the pace, or 1 s with no pace. A stage counts when its
  time is in the period, also when its attempt is not complete. The peak of a stage is the
  largest count in a window, and the report gives the counts of all three stages at that
  window. An interval needs both events in one attempt, and belongs to the period of its later
  event. `spanning_start` counts the intervals whose first event is before the period, and
  `spanning_end` those whose first event is in the period and whose later event is at or after
  its end. `not_confirmed` and `not_finalized` count the attempts that started in the period
  and have no such event in the read. Thus the assignments of the period are the samples, less
  `spanning_start`, plus `spanning_end` and the attempts with no later event. An unpaired
  confirmation or finalization counts in its stage, and apart by its event name.
- **Finalization.** Only an `event finalized` counts. The benchmark client sets a marker when
  the calls of a consumer return, also with no lifecycle. The report never reads it.
- **Timeline.** A workload with `timeline` stores one row for each millisecond that has an
  event: the rolling count of each stage. `publish-paced` stores it. Above 5,000 rows the
  report stores only their number.

### Build

- `qa/capacity-core.js`: `windowPeak`, `lifecycleEventsQuery`, `lifecycleAttempts` and
  `lifecycleReport`. They are pure, except the query text.
- `qa/capacity.js`: each workload with a pace or a lifecycle reads the events one time after
  the window, and adds `lifecycle` to the measurement. A workload with no lifecycle must
  report no finalization. A lifecycle workload must have one paired `event finalized` for each
  finalized queue row.
- `qa/lifecycle-attempts.js`, in `make check`: a recovery and a release before the
  confirmation each start a second delivery attempt, and a confirmation with no finalization
  counts no finalization. The probe asserts counts, order and identity of the committed
  events, and no time. Thus step 9 of SOP 0021 does not apply.
- SOP 0006, step 6, has the rule for the report.

### Tests

| Category          | Test                                                                                                                                                                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deterministic     | 60 assignments at 990 ms and 41 at 1,010 ms give a peak of 101 at 990 ms. Two at 0 and 1,000 ms give 1                                                                                                                                                               |
| Deterministic     | One attempt at 0, 20 and 75 ms gives 20, 55 and 75 ms                                                                                                                                                                                                                |
| Deterministic     | Assignments at 0 and 1,200 ms, confirmations at 10 and 1,210 ms, finalizations at 100 and 1,300 ms: each peak is 1. With the first finalization at 1,250 ms, only the finalization peak is 2, and the interval from the confirmation to the finalization is 1,240 ms |
| Deterministic     | Assignments over 5 s and five finalizations in 5 ms: the assignment peak is 1 and the finalization peak is 5. The timeline row at 5,000 ms has 0 assignments                                                                                                         |
| Deterministic     | A release, a recovery and a dead letter end an attempt. A confirmation of another consumer, a second confirmation and a stage with no open attempt are unpaired. Two groups with one queued event. Two events in one millisecond in the order of their IDs           |
| Deterministic     | An event at `from` counts, an event at `to` does not, an earlier first event spans the start                                                                                                                                                                         |
| Temporal          | Two events 999, 1,000 and 1,001 ms apart give a peak of 2, 1 and 1 in each stage                                                                                                                                                                                     |
| Integration       | `qa/lifecycle-attempts.js`, cases A to D                                                                                                                                                                                                                             |
| Measurement check | A confirmation with no `event finalized` gives no finalization and no interval that ends at one: a unit test, case C of the probe, and the assertion of the benchmark                                                                                                |

The tests of the pace (issue #26): 100 assignments at 0 ms and one at 999 ms give a window
maximum of 101 and `above_pace`; the last at 1,000 ms gives 100. In time order, each pair 100
positions apart is at least 1 s apart, and this agrees with `above_pace`.

### Finding: the admin read of the paces

Before 2026-12-26, `statistics_read_paces` (`lineage/0167`) counted the assignments of the queue rows
in fixed windows. It missed a peak across two windows. It also missed each released or recovered
assignment, because the row keeps only its last assignment time. The pace counts those
assignments (RFC 0035). Question 9 has the options, and "Admin read of the paces" has the change.

### Results (2026-12-22)

- **Mutations,** each in `qa/capacity-core.js`, then removed. Each failed `make lint`:
  - the window with `>` in place of `>=`: 3 tests (the peaks of 101, of 999 to 1,001 ms, and of
    the spread stages)
  - a confirmation paired with the first assignment of the queued event: 3 tests (the ends of
    an attempt, the unpaired stages, two groups), and case A of the probe
  - a sort by the time, not by the event ID: 1 test (two events in one millisecond)
  - a confirmation counted as a finalization when no `event finalized` exists: 1 test (the
    measurement check)
- **Checks:** `make lint` passed. `make check-integration ONLY=lifecycle-attempts` passed in
  113 s. `make check` passed in 714 s. Another `make check` of a parallel session ran on the
  workstation at the same time.
- **`make bench`** (smoke, workstation, 0.5 CPU): 51 s. `lifecycle-history-100` reports 73 and
  78 assignments, confirmations and finalizations, and each finalized queue row has its
  `event finalized`.
- **`make bench PROFILE=capacity JOBS=1 ONLY=publish-paced WRITERS=2 REPETITIONS=1`**
  (workstation, 0.5 CPU): 51 s. The window maximum of the assignments equals the pace in both
  groups (50 and 10 for each second). The confirmation peak is 52 and 12: a confirmation burst
  is larger than the pace of the assignments, as issue #24 predicts. No finalization, because
  the workload has no lifecycle. From the assignment to the confirmation: p50 20 ms and 14 ms,
  p99 74 ms and 67 ms. The timelines have 489 and 100 rows.
- **Review:** two rounds. The second `make check` passed in 741 s.
- **Token use:** about 290k tokens for the plan, about 250k for the implementation, and about
  65k for the two review rounds.

### Admin read of the paces: method and limits (2026-12-26)

Claude Code decided the points of this section and the next one. The developer did not review
them, and can change each one. This part was written before any run.

**Outcome.** Option B is built: `statistics_read_paces` reads the assignments from the log. The cost
passes the limits ("Result 2").

**Question.** What does option B of question 9 cost, and which way of reading it is best?

**What the read must know.**

- The log is one table, with the primary key `event_id` and no index on the aggregate or the time.
  The projection `aggregates` is partitioned by the aggregate, with the primary key
  `(aggregate, root, event_id)`.
- An assignment is an `event queued` that names a consumer for the group, or an `event assigned`.
  Both have the ID of the queued event as their root, not the group.
- The peak uses `recorded_at` with its microseconds, as the check of the pace does. The window is
  `[t, t + seconds)`.
- **Peak in one sort.** Each assignment gives a step of +1 at its time, and a step of -1 at its time
  plus the seconds of the pace. The -1 comes first at the same time. The largest running sum is the
  peak. It needs one read of the log for all groups, also with different seconds. A sort that is
  larger than `work_mem` goes to disk, so the memory has a limit.

**Step.** `pace-read` in `qa/microbench.js`, with the designs in `qa/pace-read-designs.sql`. The
seed has 10 million log events over 14 days, and about 2.4 million queue rows in 10 groups. One
group has 50 % of the queue. 20 % of the work waits and gets an `event assigned`. 1 % is released
and assigned again.

| Design    | Read                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `log`     | The range of the log from the first day on (`event_id_lower_bound`), one time for all groups                                                                                   |
| `control` | The same as `log`                                                                                                                                                              |
| `queue`   | The queue rows of each paced group, then the coordination events of each by their root in `aggregates`, then those events in the log. A row with no assignment time counts too |
| `fixed`   | The read before the change: the queue rows in fixed windows                                                                                                                    |
| `events`  | `statistics_read_events(14)`, as the overview of the portal calls it                                                                                                           |
| `growth`  | `statistics_read_log_growth(8)`, as the overview of the portal calls it                                                                                                        |

Four cells: one small paced group (5.6 % of the queue), or three paced groups with the large one,
each with 7 days (the default, and the call of the portal) and 14 days (the whole log). One warm-up
round and 6 measured rounds, in a balanced order: each design runs one time in each place. The step
fails when `log` and `queue` return different peaks.

**Limits.** Each value is the median of the ratios of the rounds. No limit changes after a run.

| ID  | Rule                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | A cell is valid when the report has no environment problem, and `control` over `log` is from 0.98 to 1.02. Repeat a run with a cell that is not valid once |
| P2  | With 7 days, the read is at most 1.00 times `events`. Then it is not the slowest part of the overview                                                      |
| P3  | With 14 days, the same period as `events`, the read is at most 1.50 times `events`                                                                         |
| P4  | No new index, column or trigger. RFC 0057 permits no load on the hot path with no benchmark                                                                |

- **Selection:** of the designs that meet P2 to P4 in each cell, the one with the shortest time in
  its slowest cell. Inside the spread (p25 to p75), the simpler design.
- **No design passes:** the read stays as it is, and this RFC records the best alternative.
- **Not a reference.** The runs are local, with other work on the machine, so they are an
  indication. The ratios are from one run, so the load hits each design about equally.

```sh
make bench-micro STEP=pace-read SIZES=1 OUTPUT=<file>    # smoke, not the result
make bench-micro STEP=pace-read SIZES=10 OUTPUT=<file>   # the result
```

**Changes after the smoke runs (2026-12-26), before the result.** No limit changed.

- At 1 million events, `log` took 1.78 times `events` in the cell of three groups and 14 days, above
  P3. A function scan for each event expanded the two lists. Now both designs expand them in the
  select list, and the ratio is 1.40.
- The plan of `log` compared each assignment with each paced group. The planner cannot estimate the
  number of assignments. Now the routine has nested loops off, so it uses a hash join.
- A fifth cell shows this: `many`, with all 10 groups and 990 paced groups with no work, and 7 days.
  P1, P2 and P4 apply to it.
- `log` is now the routine of the lineage itself. A first run at 10 million events was stopped in
  its first cell for these changes. It gave no value.

| Resource | Configured limit  | Expected peak    | Observed use                                      |
| -------- | ----------------- | ---------------- | ------------------------------------------------- |
| CPU      | 0.5 CPU (default) | 0.5 CPU          | at the quota                                      |
| RAM      | 1 GiB (default)   | below 1 GiB      | 1 GiB with the page cache, no OOM, 44 MiB of anon |
| Storage  | none              | below 10 GiB     | log 3.2 GiB and queue 0.8 GiB, with their indexes |
| Time     | none              | 30 to 90 minutes | result 1: 144 minutes, result 2: 70 minutes       |
| I/O      | none              | unknown          | result 2: 872 GB read, 109 GB written             |

#### Result 1: `log` misses P3 (2026-12-26)

Commit `924d4bd`, 10,000,246 log events, 2 hours 24 minutes, load 8 to 14 on 4 CPUs, no environment
problem. Each cell is valid: the control is from 0.981 to 1.010. Ratios to `events` (median), and the
time of `log`:

| Cell        | `log`     | `queue` | `fixed` | Time of `log` | Limit    |
| ----------- | --------- | ------- | ------- | ------------- | -------- |
| `small_7d`  | 0.501     | 1.213   | 0.005   | 12.3 s        | P2: 1.00 |
| `large_7d`  | 0.751     | 1.797   | 0.053   | 18.5 s        | P2: 1.00 |
| `many_7d`   | 0.798     | 2.203   | 0.149   | 19.5 s        | P2: 1.00 |
| `small_14d` | 1.061     | 1.988   | 0.011   | 26.5 s        | P3: 1.50 |
| `large_14d` | **1.652** | 3.297   | 0.121   | 41.1 s        | P3: 1.50 |

- **`queue` fails P2 and P3.** Its plan in `large_14d` joins the queue, `aggregates` and the log, with
  304,000 temporary blocks and 561,000 shared buffers. `log` has 27,000 and 467,000. The root is the
  queued event, so the projection has no range for a group. At 1 million events, with one small group,
  `queue` was as fast as `log`. The step does not have `queue` any more.
- **`log` passes P2 and fails P3.** It reads the range of the primary key one time (`log_pkey`), as
  `events` does. Then it sorts two steps for each assignment, 2.9 million rows with the name of the
  group as the first key.

**Change before run 2.** The key of the sort is now a number for each group. At 2 million events,
`large_14d` took 0.82 times the earlier form. A `RANGE` window with one row for each assignment took
0.81 times, but it reads all assignments again for each different length of a pace. Thus the number
is the selection. The limits stay. Run 2 has the same five cells, with `log`, `control`, `fixed` and
`events`, and 8 measured rounds, so each design runs two times in each place.

#### Result 2: `log` passes (2026-12-26)

Commit `b0906a6`, 10,000,246 log events, 70 minutes, load 11 to 14 on 4 CPUs, no environment problem.
Each cell is valid: the control is from 0.990 to 1.000. Ratios to `events` (median, p25 to p75):

| Cell        | `log`                | `fixed` | Time of `log` | Limit    |
| ----------- | -------------------- | ------- | ------------- | -------- |
| `small_7d`  | 0.515 (0.49 to 0.53) | 0.006   | 12.3 s        | P2: 1.00 |
| `large_7d`  | 0.699 (0.70 to 0.70) | 0.054   | 16.5 s        | P2: 1.00 |
| `many_7d`   | 0.825 (0.82 to 0.84) | 0.151   | 19.6 s        | P2: 1.00 |
| `small_14d` | 1.091 (1.08 to 1.09) | 0.012   | 25.8 s        | P3: 1.50 |
| `large_14d` | 1.469 (1.46 to 1.48) | 0.131   | 34.7 s        | P3: 1.50 |

- **Selection: `log`.** It passes P2, P3 and P4, so the read is built (`lineage/0167`). It adds no
  index, column or trigger.
- **P3 has a small margin** (1.469 of 1.50).
- **The read is not cheap.** It takes 5 to 89 times the time of the earlier read, because it reads
  each log event of the days. In the overview, the call with 7 days takes 12 to 20 s at 10 million
  events and 0.5 CPU, where `events` takes 24 s. Without a paced group, it does not read the log.
- **Limits of the read.** As the other statistics, it can miss an event whose ID is below the bound
  of the first day (`event_id_lower_bound`). It uses the pace of now for all days.
- **If the read becomes too slow:** a partial index on the assignment events of the log is the next
  option. It costs time in each publication, so it needs a benchmark of the write path first.
- **Not verified:** a run on reserved CPUs, and a log above 10 million events.

**Tests.** `tests/pgtap/pace-peak.sql`, with chosen times and no clock: the peak of 101, the end of
the window, the groups of one event with different paces, a released and reassigned event (2), a recovered
event, and the days.

**Mutations,** each in `lineage/0167`, then removed. Each failed `make check-integration`:

| Mutation                                            | Failed assertions of `pace-peak.sql` |
| --------------------------------------------------- | ------------------------------------ |
| The queue rows in fixed windows, as before          | 4, 5, 10 and 11                      |
| No `event assigned`                                 | 4, 5 and 10                          |
| The +1 before the -1 at the same time               | 6                                    |
| A group with no consumer counts                     | 8                                    |
| No condition on the time, only the range of the IDs | 1 and 5                              |

## Backpressure limits (issues #25 and #26)

### Now

- One unconfirmed queued event for each consumer in a group (`lineage/0027`). A confirmation
  frees it and can assign the next event at once (`lineage/0060`). RFC 0023 records:
  "Confirmation, not finalization, is the right moment" (2026-11-17).
- A finalization is an append of `event finalized`. It starts no assignment pass
  (`tests/event-publishing.feature`, "A finalization assigns nothing").
- Two scenarios of `@pgtap:queue-waiting` prove the examples of issue #25 with only the gate of
  today: a confirmation of A makes B eligible.

### Decided or stated by the developer

- A confirmation is the ACK. A finalization tells that the processing ended.
- One rolling pace of the assignments stays. The three rates do not become three caps. A freed
  slot gives no credit to the pace (RFC 0035).
- An assignment occupies one slot in each gate that applies, and each limit that applies must
  pass.
- The acceptance criteria of issues #25 and #26 apply if the limits are built.
- RFC 0057: no load on the hot path with no benchmark. A consumer can confirm ahead (S5).

### Proposed, not decided

The finalization gate, the scope, the configuration, the defaults ("candidates pending
discussion"), the hard limit on ongoing work, and what a finalization starts.

### Questions for the developer

Each recommendation is the recommendation of Claude Code, not an answer of the developer.

| #   | Question                                 | Options                                                                                                                                                                                                                                                                                                                                        | Recommendation                                                                                                         |
| --- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | Term                                     | A: keep "confirmation", and name the limits by the states of a queued event: unconfirmed, ongoing and unfinished. B: rename confirmation to acknowledgement in the model, the events and the code (166 files). C: ACK only in the names of the limits.                                                                                         | A. C breaks rule 3 of SOP 0014. `ACK_RECOVERY` already exists as a name.                                               |
| 2   | Which limits                             | A: none in the database; the SDK helper confirms only when a slot is free. B: an unfinished limit (the finalization gate of issue #25). C: B, and a hard ongoing limit with admission at the confirmation.                                                                                                                                     | B, then C. A cannot give a limit that consumers share, and a late confirmation breaks the rule to start only after it. |
| 3   | Scope                                    | A: each consumer in a group. B: the group. C: one consumer across groups, which crosses the group locks.                                                                                                                                                                                                                                       | A and B. Not C in the first build: the consumer limits its own total.                                                  |
| 4   | Configuration                            | A: an event of the group, as `consumer group paced`, with optional `unconfirmed`, `ongoing` and `unfinished`, a projection and its own role. Omitted is no limit, except unconfirmed, which stays 1. B: a capacity in `consumer registered`. C: a setting (SOP 0016). D: on the subscription, as the recovery mode.                            | A, and B later only if the consumers of one group need different capacities.                                           |
| 5   | A full ongoing limit at the confirmation | A: refuse with its own SQLSTATE; the consumer confirms again after its own finalization. B: wait in the database: not possible, because the confirmation holds the group lock and the finalization needs it. C: record a pending confirmation, and admit it at a finalization with a notification.                                             | A for the consumer scope. The group scope also needs question 6.                                                       |
| 6   | What a finalization starts               | A: nothing, as today; then the gate of issue #25 waits for an unrelated pass. B: an entry point `consumers_finalize_with_retry` that appends the event and runs the pass only in a group with a limit (a breaking change of the handbook, SOP 0010, the SDK and the tests). C: the pacer steps the groups with a limit (up to one round late). | B, with a `bench-micro` step and a control.                                                                            |
| 7   | How to count                             | A: count the rows under the group lock; unfinished is unconfirmed plus ongoing, and each end frees a slot once. B: stored counters.                                                                                                                                                                                                            | A, and B only if the measurement needs it. A draining consumer keeps its ongoing work in a group count.                |
| 8   | Defaults                                 | Decide after the benchmark of issue #26: unconfirmed 1, ongoing at the declared capacity, and no unfinished limit, against an unfinished limit of 4.                                                                                                                                                                                           | Decide after the benchmark.                                                                                            |
| 9   | The admin read of the paces              | A: no change; a comment tells the limit. B: `statistics_read_paces` takes a rolling peak from the log events. C: a new read of the three stages.                                                                                                                                                                                               | B, after a measurement of its cost.                                                                                    |

### Decisions of 2026-12-24 (Claude Code)

The developer delegated the open questions of this RFC that need no input of the developer
(session of 2026-12-24: "if there is things you think you can work though without my input?
if so then pls do"). Claude Code decided the points below. The developer did not review them,
and can change each one.

- **Questions 1 to 7 and 9:** the recommendation of the table.
- **Question 8:** after the benchmark of issue #26, as recommended. Until then no new limit
  applies by default: unconfirmed stays 1, and `ongoing` and `unfinished` are not set.
- **Condition for question 6:** the build stops when the control of its `bench-micro` step is
  not from 0.98 to 1.02 (met: see "Result on sds-01").

### Work

The backlog holds the work: the decision, the build of the decided limits, the benchmark of
the prefetch, and the admin read.

## Build of the limits (2026-12-26)

The points below complete the decisions of 2026-12-24. Claude Code decided them. The developer did
not review them, and can change each one.

### Design

| Topic                      | Design                                                                                                                                                                                                                              | Reason                                                                                                                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Events                     | `consumer group limited` sets all limits of the group, and `consumer group unlimited` removes them. The fields are `consumer_` or `group_` with `unconfirmed`, `ongoing` or `unfinished`, each 1 to 1000. At least one is necessary | Question 4. An event is the whole configuration, as for the pace. The maximum keeps each count short                                                                                                       |
| Projection                 | `consumer_group_limits` (lineage 0195 to 0197). A group with no row has the behavior of before                                                                                                                                      | Question 8: no new default. The row of a limited group has `consumer_unconfirmed` 1 when the event leaves it out                                                                                           |
| Role                       | `limiter_consumer_group`, with `writer_log`, `publisher_log` or `deriver_log`                                                                                                                                                       | Question 4, and the pattern of `pacer_consumer_group` (ADR C04)                                                                                                                                            |
| Assignment                 | The limits of the group reduce the allowance of the pace: the smallest value applies. The limits of a consumer decide which consumers are eligible (`consumer_queues_select_limited`)                                               | Each limit that applies must pass. The routine of a group with no limits (`consumer_queues_select_consumer`) stays as it was                                                                               |
| Order of the consumers     | The least unconfirmed work first, then the order of before                                                                                                                                                                          | A limit above 1 must not give all work to one consumer. At a limit of 1, the order is the order of before                                                                                                  |
| Count                      | The rows under the group lock (question 7). Each count stops at its limit, reads one index in its order, and has the settings of RFC 0073                                                                                           | The cost follows the limit, not the queue. A stored counter can be wrong after an end that it does not see                                                                                                 |
| Old snapshot               | A pass and a confirmation read the row of the limits. When it exists, they update it before they count                                                                                                                              | Under `REPEATABLE READ`, a count of old rows would exceed the limit. The update fails with 40001 (ADR C02)                                                                                                 |
| Full ongoing limit         | The confirmation raises SQLSTATE 53400 (`configuration_limit_exceeded`), before it appends. Work that the consumer cannot confirm keeps the error 55000                                                                             | Question 5. No other routine of the system raises 53400                                                                                                                                                    |
| Next try of a confirmation | After the own finalization, or after a pause. The SDK has `confirmWhenAdmitted`, with a pause of 100 ms                                                                                                                             | The refusal rolls back, so the database has no record of who waits. The work is assigned already, so no assignment is lost. A pending confirmation with a notification is option C, which was not selected |
| Finalization               | `consumers_finalize_with_retry` appends `event finalized`. In a group with a row of limits, it runs the assignment pass. `log_insert_with_retry` refuses `event finalized`                                                          | Question 6. A finalization on the old path would free a slot and assign nothing, so work could wait with a free consumer. One path is the pattern of the confirmation                                      |
| Change of the limits       | Each of the two events runs a pass in the same call, after the append. A lower limit takes no work back                                                                                                                             | As for `consumer group unpaced`. A pass in the projection would decide again in a replay (ADR B02)                                                                                                         |
| Group `index builder`      | `consumer group limited` is refused with 42501                                                                                                                                                                                      | The builder finalizes with no pass, so a limit could stop the builds                                                                                                                                       |

**No waiting work stays when a slot becomes free.** Each end of a slot runs a pass: the confirmation,
the finalization, the release at an unregister, and the change of the limits run it in their own
call. A recovery and a dead letter happen in the pass, before its counts. The connection watcher
runs a pass after a crash. A pass that stops at a full window of the pace, and due work, continue in
the pacer step.

**Breaking change.** A consumer that appends `event finalized` with `log_insert_with_retry` gets
SQLSTATE 42501, and must call `consumers_finalize_with_retry`. In the SDK,
`consumersFinalizeWithRetry` replaces `finalizeEvent` and `finalizeEvents`.

### Limits of the design

- Under `REPEATABLE READ` and `SERIALIZABLE`, a transaction whose snapshot is older than the
  **first** `consumer group limited` of the group does not see the row, so it does not apply the
  limits. The pace has the same limit.
- A consumer that hangs with its connection open keeps its ongoing slots. With a limit of the
  group, it can stop the group. Issue #26 has no time limit for ongoing work, and this build adds
  none.
- A consumer that waits for a slot of the group polls. No order exists between two such consumers.
- A consumer with `consumer_unfinished` 1 and `consumer_unconfirmed` above 1 has at most 1: the
  smallest limit applies. The contract does not refuse such a combination.
- The portal shows no limits, and cannot set them. `structure_read_limits` and the SDK can.

### Tests of the limits

| Criterion                                                                   | Test                                                                                                                                    |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| #25: when B becomes eligible, with each gate                                | `backpressure-limits.sql`, groups `qa-one` and `qa-two`; the committed state from a second session: `qa/backpressure-limits.js`, case 4 |
| #25: the finalization of A leaves the unconfirmed slot of B occupied        | `backpressure-limits.sql`, group `qa-one`                                                                                               |
| #26: the configuration, alone, together, omitted and not valid              | `backpressure-limits.sql`, the first 11 tests                                                                                           |
| #26: each limit alone and together, and unfinished = unconfirmed + ongoing  | `backpressure-limits.sql`: a group for each limit, and 400 random transitions with all six                                              |
| #26: two assignments race for one slot                                      | The probe, case 1, with a COMMIT and a ROLLBACK of the first                                                                            |
| #26: two confirmations race for the last ongoing slot                       | The probe, case 2, with a COMMIT and a ROLLBACK of the first, and the progress after a finalization                                     |
| #26: one consumer with one ongoing slot does not block itself               | The probe, case 3, with the committed order; the scenario of `confirmWhenAdmitted` in `tests/sdk/consumer.feature`                      |
| #26: rollback, unregister, disconnect, recovery, dead letter, reassignment  | `backpressure-limits.sql`, groups `qa-drain`, `qa-closed` and `qa-due`; the probe, cases 1, 2, 4 and 5 (a crash, with the watcher)      |
| #26: a free slot does not pass the pace, and a window does not pass a limit | `backpressure-limits.sql`, group `qa-both`                                                                                              |
| #26: 100 assignments in each second, in each window                         | The probe, case 8: 370 events, 3 publishers, 2 sessions that step the group                                                             |
| #26: the defaults                                                           | Not here: the item `backpressure-prefetch-benchmark`                                                                                    |
| A replay gives the same state                                               | `backpressure-replay.sql`                                                                                                               |
| Plans, also with plans kept from an empty queue                             | `queue-plans-after-empty-analyze.sql`, the paths `limits: ...` and the settings of the two new routines                                 |
| Many consumers and publishers, from notifications only                      | The probe, case 7                                                                                                                       |

### Mutations (2026-12-26)

Each mutation was made in a separate worktree, with
`make check-integration ONLY=backpressure-limits`, and then removed. Each run failed.

| Mutation                                                               | What found it                                                                                                                                                     |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No pass after a finalization                                           | `backpressure-limits.sql`, 5 tests, for example "the finalization of A assigns B"                                                                                 |
| `consumer_queues_held` without its sort settings (in the same run)     | `queue-plans-after-empty-analyze.sql`, 3 tests: the plans of an empty queue, generic plans, and the settings                                                      |
| `group_unfinished` leaves out the ongoing work                         | `backpressure-limits.sql`, 7 tests, for example "the confirmation frees no slot of group_unfinished"                                                              |
| The confirmation counts with no group lock and no update of the limits | The probe, case 2: after the COMMIT of the first confirmation, the second was not refused                                                                         |
| The pass does not update the row of the limits                         | The probe: a publication with an old snapshot did not fail                                                                                                        |
| `group_unfinished` replaces the allowance of the pace                  | `backpressure-limits.sql`: "a free slot does not pass the pace" and the random transitions                                                                        |
| The projection of `consumer group limited` runs a pass                 | `backpressure-replay.sql`: "the replay appends no event". The first form of the test did not find it, so the change of the limits in its history now assigns work |

### Benchmark: method and limits, set before any run (2026-12-26)

The run is on sds-01, with no other benchmark container (SOP 0019). The local
runs below came after the method, and they changed no limit.

**Step.** `backpressure-limits` in `qa/microbench.js`. One operation is one queued event through the
public entry points: `log_insert_and_queue_with_retry`, `consumers_confirm_with_retry` and the
finalization, each in its own transaction. The session is the consumer. The group has 100,000
finalized events and 100 ongoing events. Four designs run in a balanced order, 400 operations in
each round, 5 warm-up rounds and 40 measured rounds:

| Design    | Routines                                                                                            | Limits of the group                                                                     |
| --------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `before`  | The pass, the confirmation and the append of `cb4c325`. The finalization is `log_insert_with_retry` | None                                                                                    |
| `control` | The same as `before`                                                                                | None                                                                                    |
| `lineage` | The lineage. The finalization is `consumers_finalize_with_retry`                                    | None                                                                                    |
| `limited` | The lineage                                                                                         | All six: `consumer_unconfirmed` 1, the others 1000, so each count reads the 100 ongoing |

Each design installs its two routines, and writes and removes the row of the limits, before its
round. Autovacuum is off for the queue and the limits, and commits do not wait for the WAL. The step
fails when an event does not finish.

**Not in the comparison:** the contract, trigger and projection of the two new events exist in all
designs. They are in the condition of one trigger on the log, and in no other routine of this path.

**Limits.** The value is the median of the ratios of the 40 rounds. No limit changes after a run.

| ID  | Rule                                                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | The run is valid when the report has no environment problem, and `control_over_before` of `backpressure_item` is from 0.98 to 1.02. Repeat a run that is not valid one time |
| L2  | A group with no limits: `lineage_over_before` of `backpressure_item` is at most 1.03                                                                                        |
| L3  | A group with limits: `limited_over_before` of `backpressure_item` is at most 1.50. Above it, measure the stored counters of question 7                                      |

- **Pass:** L1 and L2. Then the condition of question 6 is met. L3 selects no design now: it tells
  if question 7 needs its option B.
- **L1 fails two times:** the build stops, as decided for question 6.
- **L2 fails:** the item stays open. The parts `backpressure_publish`, `backpressure_confirm` and
  `backpressure_finalize` show which routine costs more.

```sh
# in a clean worktree of the commit, with .agents linked, as for RFC 0073
node .agents/qa/swarm.js micro backpressure-limits backpressure-limits-smoke-1 \
  --cpuset 4,12 --cgroup-parent bench.slice --memory 1
node .agents/qa/swarm.js micro backpressure-limits backpressure-limits-1 \
  --cpuset 4,12 --cgroup-parent bench.slice --memory 1
```

The step has no smaller form, so the first run is the smoke: it shows the time and the resources,
and it is not the result. The equivalent make command is
`make bench-micro STEP=backpressure-limits CPUSET=4,12 CGROUP_PARENT=bench.slice MEMORY=1`.

| Resource | Configured limit          | Expected peak         | Observed use |
| -------- | ------------------------- | --------------------- | ------------ |
| CPU      | database `4,12`, no quota | 1 logical CPU         | unknown      |
| RAM      | database 1 GiB            | below 1 GiB           | unknown      |
| Storage  | none                      | below 1 GiB: estimate | unknown      |
| Time     | none                      | unknown               | unknown      |
| I/O      | none                      | unknown               | unknown      |

#### Local runs: an indication only (2026-12-26)

Two runs of `make bench-micro STEP=backpressure-limits` on the development machine, with other work
on it (load 8 to 15 on 4 CPUs) and the default quota of 0.5 CPU for the database. They prove that the
step works. They are not a result for L1 to L3. Each took 15 to 16 minutes, with a memory peak of
113 MiB in the database container.

| Ratio to `before` (median) | Run 1, commit `9380736` | Run 2, commit `dd713ae` |
| -------------------------- | ----------------------- | ----------------------- |
| `control`, item            | 1.004                   | 0.979                   |
| `lineage`, item            | 1.037                   | 1.037                   |
| `lineage`, publication     | 1.008                   | 0.996                   |
| `lineage`, confirmation    | 1.023                   | 0.979                   |
| `lineage`, finalization    | 1.146                   | 1.172                   |
| `limited`, item            | 1.751                   | 1.515                   |

Between the runs, the pass and the confirmation got a read of the limits before the update, and a
pass counts only when work waits. The control of run 2 is outside L1. **L2 is at risk:** the
finalization of a group with no limits costs more in both runs. It has one more routine call, builds
the body in the database, and reads one key of the limits.

#### Result on sds-01 (2026-12-26)

**L1 and L2 pass, so the build is merged. L3 does not pass.** Runs `backpressure-limits-smoke-1`
(receipt `4e8b5d72`) and `backpressure-limits-1` (`ef1159bc`), commit `7a589e0`, with no
environment problem. The second run is the result. Each took about 5 minutes.

| Ratio to `before` (median) | Smoke | Result | Limit            |
| -------------------------- | ----- | ------ | ---------------- |
| `control`, item            | 1.003 | 0.996  | L1: 0.98 to 1.02 |
| `lineage`, item            | 1.022 | 1.017  | L2: 1.03 at most |
| `lineage`, publication     | 1.004 | 1.012  | none             |
| `lineage`, confirmation    | 1.009 | 1.011  | none             |
| `lineage`, finalization    | 1.080 | 1.053  | none             |
| `limited`, item            | 1.663 | 1.652  | L3: 1.50 at most |
| `limited`, publication     | 1.421 | 1.413  | none             |
| `limited`, confirmation    | 1.825 | 1.812  | none             |
| `limited`, finalization    | 2.108 | 2.032  | none             |

- An event of a group with no limits takes 2,231 µs against 2,199 µs.
- L3 is above its limit, so question 7 needs a measurement of the stored counters (backlog item
  `backpressure-stored-counters`). The `limited` design is the most expensive configuration: all
  six limits, each at 1000 except `consumer_unconfirmed`, and 100 ongoing events for each count.
