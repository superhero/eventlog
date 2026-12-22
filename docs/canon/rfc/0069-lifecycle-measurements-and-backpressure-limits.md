# RFC 0069: Lifecycle measurements and backpressure limits

2026-12-22 · Developer and Claude Code · Outcome: measurements built (issue #24); the
backpressure limits are open, the developer decides (issues #25 and #26)

## Job

- **Issue #24:** measure the assignments, the confirmations and the finalizations of each
  consumer group: their counts, rates and peaks in one rolling window, and the time between
  the stages of each delivery attempt.
- **Issue #25:** name the gate of today, and support a gate on finalization.
- **Issue #26:** combine the backpressure limits with the pace of the assignments.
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
  event. `spanning_start` counts the intervals whose first event is before the period.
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

`statistics_read_paces` (`lineage/0167`) counts the assignments of the queue rows in fixed
windows. It misses a peak across two windows. It also misses each released or recovered
assignment, because the row keeps only its last assignment time. The pace counts those
assignments (RFC 0035). Question 9 has the options.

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
- **Token use:** about 290k for the plan, and the implementation and review are recorded in
  the commit that closes the review.
