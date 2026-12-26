# RFC 0069: Lifecycle measurements and backpressure limits

2026-12-22 · Developer and Claude Code · Outcome: measurements built (issue #24); the
backpressure limits decided (2026-12-24) and built (2026-12-26) by Claude Code (issues #25 and #26),
and the recommended limits come from a benchmark (2026-12-26)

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
  applies by default: unconfirmed stays 1, and `ongoing` and `unfinished` are not set. The result: see
  "Result of the prefetch benchmark on sds-01".
- **Condition for question 6:** the build stops when the control of its `bench-micro` step is
  not from 0.98 to 1.02 (met: see "Result on sds-01").

### Work

The backlog holds the work: the decision, the build of the decided limits, the benchmark of
the prefetch, and the admin read.

## Build of the limits (2026-12-26)

The points below complete the decisions of 2026-12-24. Claude Code decided them. The developer did
not review them, and can change each one.

### Design

| Topic                      | Design                                                                                                                                                                                                                                 | Reason                                                                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Events                     | `consumer group limited` sets all limits of the group, and `consumer group unlimited` removes them. The fields are `consumer_` or `group_` with `unconfirmed`, `ongoing` or `unfinished`, each 1 to 1000. At least one is necessary    | Question 4. An event is the whole configuration, as for the pace. The maximum keeps each count short                                                                                                       |
| Projection                 | `consumer_group_limits` (lineage 0195 to 0197). A group with no row has the behavior of before                                                                                                                                         | Question 8: no new default. The row of a limited group has `consumer_unconfirmed` 1 when the event leaves it out                                                                                           |
| Role                       | `limiter_consumer_group`, with `writer_log`, `publisher_log` or `deriver_log`                                                                                                                                                          | Question 4, and the pattern of `pacer_consumer_group` (ADR C04)                                                                                                                                            |
| Assignment                 | The limits of the group reduce the allowance of the pace: the smallest value applies. The limits of a consumer decide which consumers are eligible (`consumer_queues_select_limited`)                                                  | Each limit that applies must pass. The routine of a group with no limits (`consumer_queues_select_consumer`) stays as it was                                                                               |
| Order of the consumers     | The least unconfirmed work first, then the order of before                                                                                                                                                                             | A limit above 1 must not give all work to one consumer. At a limit of 1, the order is the order of before                                                                                                  |
| Count                      | The rows under the group lock (question 7). Each count stops at its limit, reads one index in its order, and has the settings of RFC 0073                                                                                              | The cost follows the limit, not the queue. A stored counter can be wrong after an end that it does not see                                                                                                 |
| Old snapshot               | A pass and a confirmation read the row of the limits. When it exists, they update it before they count                                                                                                                                 | Under `REPEATABLE READ`, a count of old rows would exceed the limit. The update fails with 40001 (ADR C02)                                                                                                 |
| Full ongoing limit         | The confirmation raises SQLSTATE 53400 (`configuration_limit_exceeded`), before it appends. Work that the consumer cannot confirm keeps the error 55000                                                                                | Question 5. No other routine of the system raises 53400                                                                                                                                                    |
| Next try of a confirmation | After the own finalization, or after a pause. The SDK has `confirmWhenAdmitted`, with a pause of 100 ms                                                                                                                                | The refusal rolls back, so the database has no record of who waits. The work is assigned already, so no assignment is lost. A pending confirmation with a notification is option C, which was not selected |
| Finalization               | `consumers_finalize_with_retry` appends `event finalized`. In a group with a row of limits, it updates the row, and runs the assignment pass when work waits ("Cost of the limits"). `log_insert_with_retry` refuses `event finalized` | Question 6. A finalization on the old path would free a slot and assign nothing, so work could wait with a free consumer. One path is the pattern of the confirmation                                      |
| Change of the limits       | Each of the two events runs a pass in the same call, after the append. A lower limit takes no work back                                                                                                                                | As for `consumer group unpaced`. A pass in the projection would decide again in a replay (ADR B02)                                                                                                         |
| Group `index builder`      | `consumer group limited` is refused with 42501                                                                                                                                                                                         | The builder finalizes with no pass, so a limit could stop the builds                                                                                                                                       |

**No waiting work stays when a slot becomes free.** Each end of a slot runs a pass: the
confirmation, the finalization, the release at an unregister, and the change of the limits run it
in their own call. A recovery and a dead letter happen in the pass, before its counts. The
connection watcher runs a pass after a crash. A finalization with no waiting work has nothing to
assign, so it runs no pass. A pass that stops at a full window of the pace, and due work, continue
in the pacer step.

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

## Cost of the limits (2026-12-26)

Backlog item `backpressure-stored-counters`. Claude Code decided the points below. The developer did
not review them, and can change each one.

### Method and limits, set before the runs on sds-01

**Step.** `backpressure-cost` in `qa/microbench.js`, only with `STEP`. It has the workload of the step
`backpressure-limits`: 400 events in each round, 5 warm-up rounds, 40 measured rounds, and a balanced
order. `SIZES` gives the number of ongoing events, 100 by default. Each design replaces the same
routines, so the DDL is the same for all. `qa/backpressure-cost.js` has the designs:

| Design                           | Routines                                                                                    | Limits    |
| -------------------------------- | ------------------------------------------------------------------------------------------- | --------- |
| `before`, `control`              | As in the step `backpressure-limits`                                                        | None      |
| `counts`                         | The first build of the limits (commit `b6a26f8`), a frozen copy                             | All       |
| `no_update`                      | `counts` with no update of the limits row                                                   | All       |
| `no_group_counts`                | `counts` with no count of the group                                                         | All       |
| `no_consumer_count`              | `counts` with no count of the consumer in the confirmation                                  | All       |
| `no_finalize_pass`               | `counts` with no assignment pass after a finalization                                       | All       |
| `plain_choice`                   | `counts` with the consumer choice of a group with no limits                                 | All       |
| `no_parts`                       | `counts` with none of these five parts                                                      | All       |
| `lineage`                        | The lineage: the counts with fewer reads                                                    | All       |
| `counters`, `counters_no_limits` | Stored counters in the rows of the limits and of the consumer, which the projections change | All, none |

The cost of a part is `counts` less the design with no such part. The designs with no part are not
correct, and only show the cost.

Autovacuum is off, and a design with no limits never reads the indexes of the unconfirmed and the
ongoing work of the group. Its dead entries then stay in them, and the counts of the next designs
read them. Thus the step vacuums the queue, the limits and the consumers before each round. The
step `backpressure-limits` does not, and it does not change, because L1 to L3 were set for it. At
its end, the step runs only the lineage for 25 rounds with no vacuum (`steady_item_us`). This
shows if the work of a limited group makes its own counts slower. The report also gives the sizes
of the indexes.

| ID  | Rule                                                                                                                                                                                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | A run is valid when the report has no environment problem, and `control_over_before` of `cost_item` is from 0.98 to 1.02. Repeat a run that is not valid one time                                                                                                                                                 |
| C2  | The lineage stays when, with 100 ongoing events, `lineage_over_before` of `cost_item` is at most 0.10 above `counters_over_before`. The lineage also stays when `counters_no_limits_over_before` is above 1.03, because the counters then fail L2. If not, the stored counters need a new review and a full build |
| C3  | L1, L2 and L3 do not change. The step `backpressure-limits` judges the lineage by them                                                                                                                                                                                                                            |

The value 0.10 of C2 is the price of the counts: they need no stored state that an end of an attempt
can make wrong.

**Commands.** Run them on sds-01, with no other benchmark container (SOP 0019). The first two
judge the lineage by L1, L2 and L3. The last three give the parts and rule C2:

```sh
# in a clean worktree of the commit, with .agents linked, as for RFC 0073
node .agents/qa/swarm.js micro backpressure-limits backpressure-limits-smoke-2 \
  --cpuset 4,12 --cgroup-parent bench.slice --memory 1
node .agents/qa/swarm.js micro backpressure-limits backpressure-limits-2 \
  --cpuset 4,12 --cgroup-parent bench.slice --memory 1
node .agents/qa/swarm.js micro backpressure-cost backpressure-cost-smoke-1 \
  --cpuset 4,12 --cgroup-parent bench.slice --memory 1
node .agents/qa/swarm.js micro backpressure-cost backpressure-cost-1 \
  --cpuset 4,12 --cgroup-parent bench.slice --memory 1
node .agents/qa/swarm.js micro backpressure-cost backpressure-cost-900 \
  --sizes 900 --cpuset 4,12 --cgroup-parent bench.slice --memory 1
```

The equivalent make commands are `make bench-micro STEP=backpressure-limits` and
`make bench-micro STEP=backpressure-cost`, the last one also with `SIZES=900`, each with
`CPUSET=4,12 CGROUP_PARENT=bench.slice MEMORY=1`.

| Resource | Configured limit          | Expected peak                                                                                               | Observed use |
| -------- | ------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------ |
| CPU      | database `4,12`, no quota | 1 logical CPU                                                                                               | unknown      |
| RAM      | database 1 GiB            | below 1 GiB                                                                                                 | unknown      |
| Storage  | none                      | below 1 GiB: estimate                                                                                       | unknown      |
| Time     | none                      | 5 minutes for `backpressure-limits`, and 15 minutes for `backpressure-cost`: estimate, 12 designs against 4 | unknown      |
| I/O      | none                      | unknown                                                                                                     | unknown      |

### The designs

| Design                      | What it does                                                                                                                                                                                                                                                                                                                              | What it can break                                                                                                                                                                                                                                                                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fewer reads (the lineage)   | A finalization runs the pass only when work waits. One call of `consumer_queues_held` gives the two counts of the group. The work of one consumer is counted only when the group holds at least the limit of the consumer. With one unconfirmed event for each consumer, the consumer choice is then the choice of a group with no limits | Nothing new is stored. An end that no routine sees cannot make a count wrong, because each count reads the queue                                                                                                                                                                                                                               |
| Stored counters (prototype) | The row of the limits and the row of the consumer hold their unconfirmed and ongoing work. The projections of the queue events change them in the same transaction                                                                                                                                                                        | Each projection that ends an attempt must change two counters: 7 events (`queued`, `assigned`, `confirmed`, `finalized`, `released`, `recovered`, `dead-lettered`). `consumer group limited` must count the queue at its place in the log. An error stays until the limits change. A group with no limits pays for a lookup in each projection |

**The row of the limits is still updated in each call.** A finalization with no waiting work
updates it too. If not, an old snapshot leaves work that waits with a free slot, in two cases: a
finalization does not see a new waiting event, or a publication does not see the free slot. The
probe `qa/backpressure-limits.js`, case 6b, tests the two cases.

**One change of behavior.** A finalization in a group with limits finds a closed connection only
when work waits, because only then it runs a pass. Otherwise the connection watcher finds it, as
it does in a group with no limits.

### Mutations of the cheaper counts

Each mutation was made in a separate worktree, with `make check-integration
ONLY=backpressure-limits`, and then removed. Each run failed with exit 2.

| Mutation                                                                 | What found it                                                                                                                                   |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A finalization does not update the row of the limits                     | The probe, case 6b: "a finalization with an old snapshot fails"                                                                                 |
| A finalization never runs the pass                                       | `backpressure-limits.sql`, for example "the finalization of A assigns B"                                                                        |
| The consumer choice compares with `>`, not `>=`                          | "a group below group_unfinished does not pass consumer_unfinished". The first form of the tests did not find it, so the group `qa-bound` is new |
| The consumer choice reads only the unconfirmed work of the group         | The random walk of `qa-walk-one`                                                                                                                |
| `consumer_unconfirmed` above 1 uses the choice of a group with no limits | 4 tests, for example "consumer_unconfirmed 2 gives each consumer two events, and spreads them"                                                  |
| The confirmation compares the limit of the consumer with `<`, not `<=`   | 5 tests, for example "a confirmation above consumer_ongoing fails"                                                                              |
| The confirmation compares the limit of the group with `>`, not `>=`      | 3 tests, for example "group_ongoing 1 refuses the confirmation of another consumer"                                                             |

### Local runs of the parts and the designs: an indication only (2026-12-26)

Development machine, with other work on it (load 9 to 18 on 4 CPUs), `CPU=2`. The values are
ratios to `before` in the same round (median of 40 rounds). They are not a result for C1, C2 or L1
to L3. Each run took 26 to 38 minutes. The control of runs 1 and 2 is outside C1.

| Design, item         | Run 1, 100 ongoing | Run 2, 100 ongoing | Run 3, 900 ongoing | Run 4, 100 ongoing, a vacuum before each round |
| -------------------- | ------------------ | ------------------ | ------------------ | ---------------------------------------------- |
| `control`            | 1.042              | 1.026              | 0.992              | 1.007                                          |
| `counts`             | 1.507              | 1.591              | 1.647              | 1.413                                          |
| `no_parts`           | 1.004              | 0.980              | 0.974              | 1.038                                          |
| `lineage`            | 1.157              | 1.189              | 1.207              | 1.167                                          |
| `counters`           | 1.092              | 1.108              | 1.051              | 1.153                                          |
| `counters_no_limits` | 1.017              | 1.037              | 0.995              | 1.028                                          |

In run 1, the lineage counted the unconfirmed and the ongoing work of the group in two calls, and
not in one. Runs 1 to 3 had no vacuum. The method got the vacuum after run 3, before any run on
sds-01.

**The cost of each part,** as a share of the time of an event with no limits (`before`):

| Part                                          | Run 2 | Run 3, 900 ongoing | Run 4, vacuum | Where                                              |
| --------------------------------------------- | ----- | ------------------ | ------------- | -------------------------------------------------- |
| All limits (`counts` less `before`)           | 0.591 | 0.647              | 0.413         | All three calls                                    |
| The assignment pass of the finalization       | 0.216 | 0.184              | 0.077         | Only the finalization: 0.19 to 0.21, 0.11 in run 4 |
| The counts of the group                       | 0.179 | 0.206              | 0.051         | The publication, and the confirmation              |
| The count of the consumer in the confirmation | 0.084 | 0.113              | 0.165         | The confirmation                                   |
| The updates of the limits row                 | 0.083 | 0.010              | -0.023        | All three calls. Not above the noise               |
| The consumer choice                           | 0.016 | 0.060              | -0.005        | The publication. Not above the noise               |

- **The noise** is about 0.05: compare the three runs with 100 ongoing events, and the parts that
  have no code in a call.
- **The dead entries are a large part of the counts.** With no vacuum,
  `consumer_queues_unconfirmed_group` grew from 8 kB to 4.9 MB in run 3, because the designs with
  no limits never read it. With the vacuum, the counts of the group cost 0.05 and not 0.18. The
  run on sds-01 shows the same: `limited` less `before` in the publication was 258 us in the first
  10 rounds and 673 us in the last 10.
- **With no vacuum, the lineage also becomes slower.** The step ends with 25 rounds of the lineage
  alone. The median of the last 5 rounds was 18 % above the first 5 in run 3, and 6 % in run 4. In
  these 10,000 events of run 4, `consumer_queues_unconfirmed_group` grew from 74 kB to 295 kB, and
  the table of the limits from 115 kB to 2.8 MB. The load of the machine also changed, so the
  cause is not proved. Autovacuum is on in an installation.

`make bench-micro STEP=backpressure-limits` (15 minutes, commit `f74d65d`), also only an
indication. A SQL probe of this work ran in another container during a part of this run:

| Ratio to `before` (median) | `control` | `lineage` | `limited` |
| -------------------------- | --------- | --------- | --------- |
| Item                       | 0.989     | 1.050     | 1.234     |
| Publication                | 0.976     | 1.020     | 1.200     |
| Confirmation               | 1.016     | 1.067     | 1.220     |
| Finalization               | 1.023     | 1.097     | 1.311     |

The two local runs of the first build gave 1.751 and 1.515 for `limited`, item. For `lineage`,
item, the first build gave 1.037 on this machine and 1.017 on sds-01.

**Risk for L2.** `lineage` is the group with no limits here, and 1.050 is above 1.03. This build
adds one expression to the pass of such a group. The local noise is too large to show if it costs
something. Only the run on sds-01 can judge L2.

### Result of the cheaper counts on sds-01 (2026-12-26)

**All rules pass: L1, L2, L3, C1 and C2.** Five runs on commit `40922a6`, with no environment
problem, on the CPUs `4,12` with 1 GiB. The memory peak was below 0.12 GiB in each run.

| Run                           | Receipt    | Time             | Use           |
| ----------------------------- | ---------- | ---------------- | ------------- |
| `backpressure-limits-smoke-2` | `69400d08` | About 5 minutes  | Smoke         |
| `backpressure-limits-2`       | `dece5acc` | About 5 minutes  | L1, L2 and L3 |
| `backpressure-cost-smoke-1`   | `f71dce2e` | Below 30 minutes | Smoke         |
| `backpressure-cost-1`         | `7143f54d` | About 25 minutes | C1 and C2     |
| `backpressure-cost-900`       | `c6ffd3c4` | About 27 minutes | 900 ongoing   |

| Ratio to `before` (median) | First build | Smoke | Result | Limit            |
| -------------------------- | ----------- | ----- | ------ | ---------------- |
| `control`, item            | 0.996       | 1.000 | 0.995  | L1: 0.98 to 1.02 |
| `lineage`, item            | 1.017       | 1.039 | 1.026  | L2: 1.03 at most |
| `lineage`, finalization    | 1.053       | 1.121 | 1.126  | none             |
| `limited`, item            | 1.652       | 1.280 | 1.258  | L3: 1.50 at most |
| `limited`, publication     | 1.413       | 1.252 | 1.236  | none             |
| `limited`, confirmation    | 1.812       | 1.294 | 1.283  | none             |
| `limited`, finalization    | 2.032       | 1.320 | 1.322  | none             |

**L2 passes with a small margin.** The smoke was above the limit, at 1.039. The method selected the
second run as the result before the runs, so L2 passes. But the two runs together say that a group
with no limits costs 3 % to 4 % more, and not surely below 3 %. Most of it is in the finalization.

The step `backpressure-cost`, item:

| Design                     | 100 ongoing | 900 ongoing |
| -------------------------- | ----------- | ----------- |
| `control`                  | 1.002       | 0.995       |
| `counts` (the first build) | 1.457       | 1.718       |
| `no_parts`                 | 1.003       | 1.006       |
| `lineage`                  | 1.137       | 1.201       |
| `counters`                 | 1.152       | 1.153       |
| `counters_no_limits`       | 0.998       | 1.017       |

- **C2: the lineage stays.** With 100 ongoing events it is 0.014 below the counters, and the rule
  permits 0.10 above. With 900 it is 0.048 above them: the counts become slower with more ongoing
  events, and the counters do not.
- **The cost of each part** with 100 and with 900 ongoing events, as a share of `before`: the count
  of the consumer in the confirmation 0.170 and 0.316, the pass of the finalization 0.116 and 0.115,
  the counts of the group 0.064 and 0.149, the updates of the limits row 0.064 and 0.063, and the
  consumer choice 0.011 and 0.080.
- **With no vacuum, the lineage becomes a little slower.** In the last 25 rounds, the median of the
  last 5 is 5 % above the first 5 with 100 ongoing events, and 6 % with 900. The table of the limits
  grew from 0.1 MB to 3.0 MB.

### Decision: keep the counts, with fewer reads

Decided by Claude Code, not reviewed by the developer.

- **The gain is almost the same.** With a vacuum before each round, the counters are 0.01 below
  the lineage. With the dead entries of the benchmark they are 0.07 to 0.16 below it.
- **The counters have a risk in each group.** Each projection of the queue looks up the row of the
  limits, also in a group with no limits. The local runs show no cost above the noise, but L2 had
  only 0.013 left on sds-01.
- **The counters can be wrong, and a count cannot.** The queue is the only state. A new end of an
  attempt frees its slot with no change in the limits.
- C2 confirms this decision, with the runs on sds-01.

### Open

- **L2 has little margin** (1.026, and 1.039 in the smoke). A later change of the finalization must
  measure L2 again.
- **The table of the limits grows.** 36,000 updates in 9,000 events made a table of 1.8 MB, with
  autovacuum off for it. A session that made its plans while the table had one page keeps a
  sequential scan of it (RFC 0073). The same 9,000 events took 80 s with this plan and 73 s with
  the index: one run each, in this order, on a loaded machine. That is not enough evidence for a
  change. The row of the pace has the same form, and was not measured.

## Defaults of the limits: benchmark of the prefetch (question 8)

Backlog item `backpressure-prefetch-benchmark`. Claude Code decided the points below. The developer
did not review them, and can change each one. This method and its limits were written before any
run, also before the local ones.

### What question 8 can decide

A consumer has a number of slots: the events that it can process at the same time. The database
does not know this number (question 4). Thus no result gives a limit to a group that has no
`consumer group limited`. The benchmark decides these three points:

- **Unfinished:** the recommended configuration for a consumer with 4 slots. It has no unfinished
  limit (up to 5 unfinished events, one of them a prefetch), or it has an unfinished limit of 4.
- **Unconfirmed:** the value when the event leaves it out. It stays 1, or it becomes higher.
- **Ongoing:** if the recommended configuration has an ongoing limit at the number of slots, or if
  the consumer alone keeps to its slots, as today.

### Designs

Each consumer has 4 slots. A limit is for each consumer.

| Design     | Limits of the group             | Most unfinished events | Role                                        |
| ---------- | ------------------------------- | ---------------------- | ------------------------------------------- |
| `none`     | None                            | 5, kept by the client  | The behavior with no limits                 |
| `prefetch` | `unconfirmed` 1, `ongoing` 4    | 5                      | The candidate of issue #26                  |
| `control`  | The same as `prefetch`          | 5                      | The noise                                   |
| `strict`   | `unconfirmed` 1, `unfinished` 4 | 4                      | No event waits behind a full consumer       |
| `deep`     | `unconfirmed` 4, `ongoing` 4    | 8                      | Shows if one prefetched event is not enough |

`strict` has no `ongoing` limit: ongoing work is a part of the unfinished work, so it cannot pass 4.
A second limit would only add its cost.

**The client is the same in all designs.** It confirms an event only when it has a free slot, and
starts the work after the confirmation returns. The work is a timer, so it uses no CPU. After the
timer, the client finalizes the event. The slot is free when the finalization returns. The calls of
one consumer go one after the other on its one connection, as SOP 0010 tells. The timers run at the
same time. Thus a confirmation is never refused. A refusal (SQLSTATE 53400) is an error of the run.

### Workloads

They are opt-in, so no profile and no existing result changes. One group, and one consumer if the
table does not tell another number.

| Workload               | Processing time                   | Load                                        |
| ---------------------- | --------------------------------- | ------------------------------------------- |
| `prefetch-short-drain` | 20 ms                             | A backlog                                   |
| `prefetch-slow-drain`  | 200 ms                            | A backlog                                   |
| `prefetch-mixed-drain` | 8 of 10 with 20 ms, 2 with 200 ms | A backlog                                   |
| `prefetch-short-open`  | 20 ms                             | 100 events in each second                   |
| `prefetch-slow-open`   | 200 ms                            | 14 events in each second                    |
| `prefetch-mixed-open`  | As `prefetch-mixed-drain`         | 45 events in each second                    |
| `prefetch-mixed-pair`  | As `prefetch-mixed-drain`         | 90 events in each second, two consumers     |
| `prefetch-paced`       | 20 ms                             | A backlog, and a pace of 100 in each second |

- **No closed loop.** A writer that waits for the finalization publishes less when the consumer is
  slow, so it hides the queue delay. Two loads replace it:
  - **A backlog** (`drain`) is published before the start and never ends in the window. It gives the
    highest use of the workers. The queue delay has no meaning there, because it only shows the
    length of the backlog.
  - **An open loop** (`open`) has arrivals at random times (Poisson) with a mean rate of 50 % to
    70 % of `slots / mean processing time`. It gives the queue delay. The use of the workers has no
    meaning there, because the rate sets it.
- **Two consumers** are necessary for a fair result. With one consumer, a prefetched event has no
  other place to go. With two, it can wait behind a full consumer while the other has a free slot.
- **Random values.** The seed is `20261226` plus the number of the round. Each design of a round
  gets the same arrivals and the same processing time for the event with the same number. The mixed
  times are shuffled in blocks of 10, so each block has the same sum.
- **Rounds.** Each repetition has two rounds: the designs in one order, then in the reverse order.
  The next repetition starts with the next design. Three repetitions give 6 rounds. `prefetch-paced`
  has one repetition, and no `control`, because no ratio judges it.
- **One cell** is one design in one round, on a new copy of the seed. The backlog is published and
  vacuumed before the start. The warm-up is 2 s (backlog) or 3 s (open loop). The window is 15 s or
  20 s.

### Values

| Value              | Definition                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Use of the workers | The processing time that is in the window, divided by the window and the slots. It uses the declared times, so a late timer does not add to it   |
| Throughput         | The finalizations that returned in the window, for each second                                                                                   |
| Queue delay        | From the scheduled arrival to the return of the confirmation, for the arrivals in the window: p50, p95 and p99                                   |
| Peaks              | The largest number of unconfirmed, ongoing and unfinished events at one time, from the coordination events in the log, in the order of their IDs |
| Database CPU       | The CPU time of the database container in the window, for each finalization in it. With a backlog, it has no publication                         |
| Largest window     | The largest number of assignments in one window of the pace (RFC 0035)                                                                           |

For a backlog, the rules judge the use of the workers, not the throughput. The two values have the
same meaning, but a count of slow events has a step of up to 4 events at each end of the window.

### Rules

Each ratio is the median of the ratios of the 6 rounds, with both designs in the same round. No
limit changes after a run that it judges.

| ID  | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1  | A workload is valid when the report has no environment problem, each cell has no flag, and all 6 rounds are complete. The flags: the generator above 90 % of one core, a timer or an arrival more than 5 ms late (p99), a backlog that ended, a backlog that did not reach the peak of its design, a database at its CPU quota, no CPU counters, fewer than 200 delays, a refused or failed call, open work that did not end in 10 s |
| B2  | The control over `prefetch`: the use of the workers from 0.98 to 1.02, the database CPU from 0.95 to 1.05, and the p95 of the queue delay from 0.95 to 1.05 or at most 2.5 ms apart. Repeat a workload that fails B1 or B2 one time                                                                                                                                                                                                  |
| B3  | No peak is above a limit that is set, in any cell. A design that breaks this is rejected, and it is a defect of the limits                                                                                                                                                                                                                                                                                                           |
| B4  | `prefetch-paced`: no window of 1 s has more than 100 assignments, in any cell                                                                                                                                                                                                                                                                                                                                                        |
| B5  | A **gain** of one design over another in one workload: 3 % more use of the workers, a p95 of the queue delay that is 10 % and 5 ms shorter, or 10 % less database CPU. A **loss** is the same in the other direction: a ratio of 0.97, of 1.10 and 5 ms, or of 1.10. A value on the limit counts                                                                                                                                     |

**Decision.** It needs the seven workloads with no pace, each valid by B1 and B2, and B3 and B4.

| Point       | Comparison             | Result                                                                    | Decision                                                                                                     |
| ----------- | ---------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Unfinished  | `prefetch` to `strict` | No gain in any workload                                                   | An unfinished limit at the number of slots: the prefetched event gives nothing                               |
|             |                        | A gain, and no loss                                                       | No unfinished limit                                                                                          |
|             |                        | A gain and a loss                                                         | No unfinished limit as the default, as today. SOP 0010 tells when each of the two is better, with the values |
| Unconfirmed | `deep` to `prefetch`   | A gain, and no loss                                                       | The value 1 gets a new review, with the values between 1 and 4                                               |
|             |                        | All other results                                                         | The value stays 1                                                                                            |
| Ongoing     | `prefetch` to `none`   | No loss of use or delay, and a CPU ratio of at most 1.50 in each workload | The recommended configuration has an ongoing limit at the number of slots                                    |
|             |                        | All other results                                                         | No ongoing limit in the recommendation. SOP 0010 gives its cost                                              |

The value 1.50 is the limit L3. If the unfinished limit is the decision, it also limits the ongoing
work, so the recommendation needs no ongoing limit.

### Limits of the method

- The client and the database are on one host, so the network delay is almost zero.
- One group, one or two consumers, 4 slots, and an almost empty log. The cost with much ongoing work
  is in "Cost of the limits".
- The consumers are in one process. A timer replaces the work, so the work has no database calls.

### Commands and resources

The host is sds-01, with no other run on the CPUs of the run (SOP 0019). The first two commands
run the seven workloads with no pace, and the third runs the paced one. The last command judges all
reports together, in the order of the runs. A repeat of a workload that is not valid is one more
report at the end of the list: it replaces only a workload that was not valid, and only one time.

```sh
# in a clean checkout of main that has the workloads, with .agents
node .agents/qa/swarm.js bench prefetch-drain-1 --profile capacity \
  --only prefetch-short-drain,prefetch-slow-drain,prefetch-mixed-drain \
  --cpuset 4,12 --runner-cpuset 5,13 --cgroup-parent bench.slice --max-load 8 --memory 1
node .agents/qa/swarm.js bench prefetch-open-1 --profile capacity \
  --only prefetch-short-open,prefetch-slow-open,prefetch-mixed-open,prefetch-mixed-pair \
  --cpuset 4,12 --runner-cpuset 5,13 --cgroup-parent bench.slice --max-load 8 --memory 1
node .agents/qa/swarm.js bench prefetch-paced-1 --profile capacity --jobs --only prefetch-paced \
  --cpuset 4,12 --runner-cpuset 5,13 --cgroup-parent bench.slice --max-load 8 --memory 1
D=.agents/benchmarks/capacity
make bench-compare MODE=prefetch REFERENCE=$D/prefetch-drain-1.json \
  REPORT=$D/prefetch-open-1.json,$D/prefetch-paced-1.json
```

The adapter reads the names of the workloads from the checkout that holds `.agents`. The equivalent
make command of a run is
`make bench PROFILE=capacity ONLY=<workloads> CPUSET=4,12 CGROUP_PARENT=bench.slice MEMORY=1`, with
`JOBS=1` for the paced one.

**Time:** about 40 minutes for the backlog (90 cells), 55 minutes for the open loop (120 cells) and
10 minutes for the pace (8 cells). It is an estimate from the windows and the local cells below. The
first run also builds the structure if its cache volume does not exist.

| Resource | Configured limit                   | Expected peak         | Observed use |
| -------- | ---------------------------------- | --------------------- | ------------ |
| CPU      | database `4,12`, no quota          | below 2 logical CPUs  | unknown      |
| RAM      | database 1 GiB                     | below 1 GiB           | unknown      |
| Storage  | none                               | below 1 GiB: estimate | unknown      |
| Time     | 2 hours for each run (the harness) | see above             | unknown      |
| I/O      | none                               | unknown               | unknown      |

### Build of the workloads

- `qa/capacity-prefetch.js`: the designs, the random values, the slots of a consumer, the peaks, and
  the rules B1 to B5 with the decision table, as pure functions.
- `qa/capacity-core.js`: the workloads. They refuse the options that they do not use, for example
  `WRITERS`. `qa/capacity.js`: the cells. The functions of the seed did not change.
- `make bench-compare` leaves the prefetch cells out of its comparison with a reference.
- **Smoke form:** `make bench ONLY=<workload>` runs one round with a window of 3 s, and only
  `prefetch` and `deep` for `prefetch-paced`. It never gives a decision.
- **Addition to the method after the first smoke, before a run on sds-01:** a failed call and open
  work that did not end are flags of B1. At first they stopped the run. No limit changed.

### Local smokes: only the function (2026-12-26)

Development machine, with other work on it (load 9 to 12 on 4 CPUs), `CPU=2`. The times and the
ratios are no result: a timer or an arrival was often late, and the database was slower than the
arrivals of 90 and 100 events in each second.

- Each workload with no pace ran one time in the smoke form. In all cells, no peak was above its
  limit, no confirmation was refused, and no call failed.
- Each backlog with no pace reached the peak of its design: 5 unfinished events for `none`,
  `prefetch` and `control`, 4 for `strict`, and 8 for `deep`.
- **In the full form,** `prefetch-short-drain` ran with one repetition: 2 rounds, 10 cells, 263
  seconds. `prefetch-paced` ran complete: 8 cells, 458 seconds, valid by B1. The
  largest window of each of its cells had 100 assignments, and it got 78 % to 92 % of its pace.
- **Watch this in the result:** in `prefetch-short-drain`, the use of the workers was 0.73 times
  the use with no limits, and the database CPU 1.46 times. The control was 1.036, outside B2. The
  limits of the rules stay as they were set before.
- **A defect of the benchmark, now fixed:** Docker can give the container another bridge address
  at a restart, for example when another container stopped before. The harness kept the old
  address, so a run with `--jobs` stopped with a connection error. Now it reads the address after
  each restart.

**Mutations,** each in a copy of `qa/capacity-prefetch.js`. Each failed the unit tests
(`qa/capacity-prefetch.test.js`):

| Part      | Mutations                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The slots | A slot that is free at the end of the work, or that the confirmation does not take. One slot too many. A refused event that goes to the end, or that keeps its slot |
| The peaks | Unfinished work with no ongoing work. A confirmation that adds before it removes. IDs in the order of text. A peak on the limit that counts as above it             |
| The use   | Work after the window. The real end of a late timer. Slots that are free before the finalization                                                                    |
| The rules | A repeat that replaces a valid workload                                                                                                                             |

### Result of the prefetch benchmark on sds-01 (2026-12-26)

**Decision by the table:**

- **Unfinished:** no unfinished limit. The prefetched event keeps the slots more busy when the
  processing time is short.
- **Unconfirmed:** the value stays 1. More prefetched events gave no gain in any workload.
- **Ongoing:** the recommended configuration has an ongoing limit at the number of slots.

Thus a consumer with 4 slots has the recommended configuration `"consumer_ongoing": 4`, and no other
value. A group with no `consumer group limited` still has no limit, except one unconfirmed event for
each consumer.

Runs `prefetch-paced-1` (receipt `3bb73db9`), `prefetch-drain-1` (`ff58e0f1`) and `prefetch-open-1`
(`727484d5`), commit `5210fce`, with no environment problem. All eight workloads are valid by B1 and
B2 at the first run, so no workload was repeated. No cell has a flag, a refused confirmation or a
failed call.

**The ratios that decide** (median of 6 rounds; the queue delay is its p95):

| Workload               | Value       | `control` / `prefetch` | `prefetch` / `strict` | `deep` / `prefetch` | `prefetch` / `none` |
| ---------------------- | ----------- | ---------------------- | --------------------- | ------------------- | ------------------- |
| `prefetch-short-drain` | Use         | 1.002                  | **1.062, gain**       | 1.007               | 0.980               |
|                        | CPU         | 0.990                  | 1.065                 | 0.947               | 1.357               |
| `prefetch-slow-drain`  | Use         | 1.001                  | 1.007                 | 1.000               | 0.990               |
|                        | CPU         | 0.997                  | 0.915                 | 0.976               | 1.179               |
| `prefetch-mixed-drain` | Use         | 0.998                  | 1.017                 | 0.998               | 0.981               |
|                        | CPU         | 0.999                  | 1.035                 | 1.021               | 1.152               |
| `prefetch-short-open`  | Queue delay | 1.013                  | 0.949                 | 0.940               | 1.030               |
|                        | CPU         | 1.003                  | 1.019                 | 0.978               | 1.043               |
| `prefetch-slow-open`   | Queue delay | 1.005                  | 0.894, gain           | 0.948               | 1.028               |
|                        | CPU         | 1.011                  | 1.061                 | 0.971               | 1.158               |
| `prefetch-mixed-open`  | Queue delay | 1.019                  | 0.947                 | 0.939               | 1.043               |
|                        | CPU         | 0.998                  | 1.026                 | 0.986               | 1.070               |
| `prefetch-mixed-pair`  | Queue delay | 0.975                  | 1.158                 | 1.020               | 1.082               |
|                        | CPU         | 0.995                  | 1.019                 | 0.991               | 1.046               |

**The values** (median of 6 rounds). The peak is the largest number of unfinished events of the group
in any round:

| Workload               | Design     | Use   | Finalized/s | Queue delay p50 / p95 / p99 (ms) | CPU/event (µs) | Peak |
| ---------------------- | ---------- | ----- | ----------- | -------------------------------- | -------------- | ---- |
| `prefetch-short-drain` | `none`     | 0.804 | 160.7       | -                                | 2,823          | 5    |
|                        | `prefetch` | 0.788 | 157.6       | -                                | 3,832          | 5    |
|                        | `strict`   | 0.740 | 148.2       | -                                | 3,596          | 4    |
|                        | `deep`     | 0.792 | 158.5       | -                                | 3,614          | 8    |
| `prefetch-slow-drain`  | `none`     | 0.957 | 19.2        | -                                | 5,093          | 5    |
|                        | `prefetch` | 0.946 | 18.9        | -                                | 6,241          | 5    |
|                        | `strict`   | 0.938 | 18.8        | -                                | 6,815          | 4    |
|                        | `deep`     | 0.945 | 18.9        | -                                | 5,860          | 8    |
| `prefetch-mixed-drain` | `none`     | 0.880 | 62.7        | -                                | 5,070          | 5    |
|                        | `prefetch` | 0.864 | 61.6        | -                                | 5,861          | 5    |
|                        | `strict`   | 0.848 | 60.4        | -                                | 5,710          | 4    |
|                        | `deep`     | 0.861 | 61.3        | -                                | 6,014          | 8    |
| `prefetch-short-open`  | `none`     | 0.492 | 98.4        | 8.3 / 25.0 / 35.0                | 4,435          | 5    |
|                        | `prefetch` | 0.492 | 98.3        | 8.4 / 25.4 / 35.3                | 4,653          | 5    |
|                        | `strict`   | 0.492 | 98.3        | 8.3 / 27.0 / 39.1                | 4,530          | 4    |
|                        | `deep`     | 0.492 | 98.3        | 7.8 / 23.8 / 35.3                | 4,546          | 8    |
| `prefetch-slow-open`   | `none`     | 0.702 | 14.0        | 13.7 / 226.0 / 298.6             | 8,977          | 5    |
|                        | `prefetch` | 0.702 | 14.0        | 17.4 / 232.3 / 325.4             | 10,257         | 5    |
|                        | `strict`   | 0.693 | 13.9        | 20.8 / 253.6 / 400.2             | 9,652          | 4    |
|                        | `deep`     | 0.702 | 14.0        | 15.4 / 215.3 / 292.2             | 9,954          | 8    |
| `prefetch-mixed-open`  | `none`     | 0.618 | 44.0        | 12.0 / 74.0 / 106.0              | 6,971          | 5    |
|                        | `prefetch` | 0.618 | 44.1        | 13.5 / 71.4 / 110.3              | 7,431          | 5    |
|                        | `strict`   | 0.618 | 44.1        | 12.6 / 77.4 / 113.4              | 7,298          | 4    |
|                        | `deep`     | 0.618 | 44.0        | 13.1 / 67.2 / 110.6              | 7,351          | 8    |
| `prefetch-mixed-pair`  | `none`     | 0.614 | 87.7        | 7.2 / 24.9 / 43.7                | 4,869          | 10   |
|                        | `prefetch` | 0.614 | 87.7        | 7.4 / 26.0 / 45.4                | 5,085          | 10   |
|                        | `strict`   | 0.614 | 87.7        | 7.0 / 22.8 / 36.9                | 4,997          | 8    |
|                        | `deep`     | 0.614 | 87.7        | 7.3 / 25.4 / 61.3                | 5,034          | 16   |

- **The gain is small, and one workload carries it.** In `prefetch-short-drain`, each round gave 6 %
  to 8 % more use of the workers. The gain in `prefetch-slow-open` is not strong evidence: without
  round 3, where `strict` was slow (see "Slow rounds"), the ratio is 0.994.
- **The ongoing limit is not free.** With a backlog, the database CPU for each event is 1.15 to
  1.36 times the CPU with no limits, and with arrivals 1.04 to 1.16 times. It protects the consumer
  when its code confirms too much. A consumer that surely keeps to its slots does not need it.
- **Two consumers:** with `prefetch`, the p95 of the queue delay is 3.4 ms longer than with
  `strict`. A prefetched event can wait behind a full consumer while the other has a free slot. The
  rule needs 5 ms, so this is not a loss.
- **B3:** no peak is above a limit. The peak of the ongoing events of a consumer is 4 in each design.
- **B4:** in `prefetch-paced`, the largest window of each of the 8 cells has 100 assignments. The
  cells got 97 % to 98 % of the pace.
- **The local values are not confirmed:** the use of the workers in `prefetch-short-drain` was 0.73
  times the use with no limits on the development machine, and is 0.98 times here.

**Slow rounds.** In 3 of the 210 cells with no pace, some calls took 0.3 s to 0.6 s more than in
the other cells: `prefetch-slow-drain` round 4 `control` (use 0.540), and `prefetch-slow-open` rounds
3 and 4 `strict` (p95 of 2,948 ms in round 3). All three have limits, but so have 168 of the 210
cells. In the first cell, one connection did all the work of the window, so a wait for a lock of
another client is not the cause. The database used little CPU. A slow write to the disk agrees with
this, but no wait was measured. The decision does not depend on these rounds, because it uses
medians and `prefetch-short-drain`. Three later runs had
no slow call: see "Result of the slow calls".

| Resource | Configured limit                   | Expected peak         | Observed use                                    |
| -------- | ---------------------------------- | --------------------- | ----------------------------------------------- |
| CPU      | database `4,12`, no quota          | below 2 logical CPUs  | at most 0.61 logical CPUs in a window           |
| RAM      | database 1 GiB                     | below 1 GiB           | peak 170 MiB                                    |
| Storage  | none                               | below 1 GiB: estimate | not measured                                    |
| Time     | 2 hours for each run (the harness) | 40, 55 and 10 minutes | about 34, 48 and 8 minutes                      |
| I/O      | none                               | unknown               | written: 2.0 GiB (backlog), 1.3 GiB (open loop) |

### Slow calls: method, set before any run that it judges (2026-12-26)

Backlog item `slow-calls-with-limits`. The question: which wait makes a call 0.3 s to 0.6 s longer,
and do the limits cause it? The rules B1 to B5 and their limits do not change.

**What the first runs already show:**

- **The client probably did not stop.** In the three slow cells, the p99 of the lateness of the
  timers was at most 1.1 ms. Thus at most 1 of 192, 3 of 327 and 3 of 302 timers were later. One
  stop of 0.3 s makes more timers late, because up to 4 events are in work at the same time.
- **The lost time was not CPU time.** The slow drain cell finalized 164 events in its window, not
  about 283, and used 1.2 s of database CPU, not 1.8 s. A plan that uses more CPU does not agree
  with this.
- **A retry after a lock timeout is not probable.** A consumer of the benchmark waits 750 ms for a
  lock before the first retry, and the server looks for a deadlock only after 1 s. The calls were
  0.3 s to 0.6 s longer.

**Waits that the code permits** in `consumers_confirm_with_retry` and
`consumers_finalize_with_retry`:

| Wait                                | Where                                                                                                                                 | In a drain cell                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| A pause of 20 ms, then 30 ms        | `pg_sleep`, only after a deadlock or a lock timeout, at most two times                                                                | No other client holds a lock            |
| The lock of the group               | `consumer_group_lock`, held to the end of the commit. With arrivals, a writer holds it while it syncs the WAL                         | Only this connection uses it            |
| The row of the limits               | An `UPDATE` in each call of a group with limits, under the lock of the group                                                          | Only this connection uses it            |
| The lock of `NOTIFY` for the server | At the commit of a call that assigns work, until the WAL sync ends. In a group with limits, a finalization can assign work too        | Only this connection sends              |
| The WAL sync                        | One for each call, because each call is one transaction. The limits add WAL (the `UPDATE` of their row), and they do not add a commit | Yes: the only wait that is always there |

The lock of a closed connection and the lock of an added group are taken only if they are free
(`pg_try_advisory_xact_lock`), so they never wait.

**Evidence of each prefetch cell** (`waits` in the report):

- **Each call** of the consumers and the writers, on the client clock: p50, p95, p99 and the
  maximum. A call is **slow** from 100 ms on. The report has the 10 slowest calls, with their time.
- **The wait sampler.** When a call is open for 50 ms, the client reads `pg_stat_activity` each
  20 ms until the call returns. A lock also gives the wait of the process that holds it. A cell with
  no such call has no sample, so the sampler does not change its cost.
- **The timer of the sampler** in each slow call: a late timer shows that the client stopped.
- **The WAL:** the number and the time of the writes and the syncs of each connection
  (`pg_stat_get_backend_io`, PostgreSQL 18), the full page images and the checkpoints.
- **The statements** that took 100 ms or more, nested ones too, and the number of retry pauses. The
  commit is not a part of a statement.
- **The autovacuum** counts of the queue tables. In the window, the I/O and the CPU pressure of the
  database, and the writes of the other containers.

**Cost.** `track_wal_io_timing` is off by default. It is on only in the database of a prefetch cell
(`ALTER DATABASE`), so no other workload changes. It adds two reads of the clock to each WAL write
and each sync, thus about 4 for each call. This is probably below 1 µs, and an event uses 5,000 µs
to 10,000 µs of CPU. It was not measured. The other counters are read outside the window. The new
cells do not replace the cells of the decision.

**What proves a cause.** The cause of a slow call is the wait that at least half of its samples
have. It needs at least 3 samples. The cause of a cell is the cause of at least half of its slow
calls in the window.

| Cause                     | The wait of the slow calls                                                | It must agree with                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Storage                   | `IO:Wal*` or `LWLock:WALWrite`, also behind a lock                        | The WAL time of the connections is at least half of the time of the slow calls. The WAL writer has no time, only counts |
| A checkpoint, as a part   | As storage, with the checkpointer in `others`                             | `checkpoints_done` increased                                                                                            |
| Data files                | `IO:DataFile*`                                                            | A slow statement in the list                                                                                            |
| A lock of the product     | `Lock:*` or another `LWLock:*`, behind a wait that is not storage         | A slow statement. The lock of `NOTIFY` (`Lock:object`) is in the commit, so it has none                                 |
| A retry                   | `Timeout:PgSleep`                                                         | `retries` above 0                                                                                                       |
| A plan or the code        | `running`                                                                 | A slow statement, and more database CPU for each event. An autoanalyze can start it                                     |
| No CPU for the process    | `running`                                                                 | No more database CPU, and more CPU pressure                                                                             |
| Autovacuum                | `Lock:*` or `LWLock:*`, with an autovacuum worker in `others`             | An autovacuum or an autoanalyze count that increased                                                                    |
| The client or the network | `client or network`, or a timer that is late by at least half of the call | No slow statement                                                                                                       |

A cell whose evidence does not agree has no known cause.

**Do the limits cause it?**

- **Yes,** if the cause is a retry, a lock of the product, or a plan or the code, in cells with
  limits, and no cell of `none` has the same cause. Then a new item has the correction.
- **No,** if the cause is storage, a checkpoint, autovacuum, no CPU, or the client: these waits are
  the same in all designs. A slow cell of `none` with the same cause is the direct proof. If no
  cell of `none` is slow, the result says so.
- **Not known,** if no cell is slow. In the first runs, 3 of 60 cells of these two workloads were
  slow. With the same rate, a run has no slow cell in about 5 % of the cases, and no slow cell of
  `none` in about 54 %. Thus repeat the run at most two times, until a cell of `none` is slow. Each
  run counts, also one with no slow cell.

**Command,** on sds-01, with no other run on its CPUs (SOP 0019):

```sh
# in a clean worktree of the commit, with .agents linked
node .agents/qa/swarm.js bench prefetch-slow-calls-1 --profile capacity \
  --only prefetch-slow-drain,prefetch-slow-open \
  --cpuset 4,12 --runner-cpuset 5,13 --cgroup-parent bench.slice --max-load 8 --memory 1
```

The run prints "No decision", because it has only two workloads. This is correct.

**Time:** about 22 minutes for each run: 30 cells of about 19 s and 30 cells of about 24 s, from the
first runs.

**Check of the function** (development machine, with other work, no result):

- The smoke form of the two workloads ran complete. One slow publication in a warm-up had the wait
  `Lock:advisory behind running`, and one of its samples `Lock:advisory behind IO:WalSync`.
- **A forced wait:** a temporary change held the lock of the group for 0.85 s in each cell of
  `prefetch-slow-drain`. Each cell had one slow call in the window (780 ms to 842 ms), with the wait
  `Lock:advisory behind Timeout:PgSleep` and `retries=1`. The first try showed `retries=0`: the
  search for the pause was wrong, and is now correct.
- **Not proved:** a slow WAL sync was not forced.
- **Mutations:** 13 changes, each in a copy of `qa/capacity-prefetch.js`, failed the unit tests: the
  timer and the stop of the sampler, the limit of 100 ms, the samples that count, the waits of a lock
  and of an idle process, the order of the calls, the late timer, the counters and the printed line.

### Result of the slow calls: the cause is not known (2026-12-26)

**No call was slow, so the runs give no cause.** Runs `prefetch-slow-calls-1` to `-3` on sds-01
(receipts `2c1729c1`, `00e90979` and `2511b364`), commit `ad7d8e3`, 60 cells each, 21 minutes each,
with no environment problem and no flag. The method permits no more repeats.

| Value                                   | `none` | Designs with limits |
| --------------------------------------- | ------ | ------------------- |
| Cells                                   | 36     | 144                 |
| Calls in the windows                    | 25,334 | 100,660             |
| The longest call (ms)                   | 22.9   | 24.0                |
| Calls with a sample (above 50 ms)       | 0      | 0                   |

- **The limits do not cause slow calls regularly.** In the first runs, 3 of the 48 cells with limits
  of these two workloads were slow. At that rate, 144 cells with none have a probability of about
  0.01 %. Thus something in the time of the first runs made the calls slow. It is not known what, and
  a rare defect of the limits is not excluded.
- **The storage was fast in these runs:** a WAL sync took 0.42 ms on average, over 144,325 syncs.
- **The evidence stays in each prefetch cell.** If a later run prints `slow calls:`, the table "What
  proves a cause" gives the cause, and a new backlog item follows.
