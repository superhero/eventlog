# RFC 0065: Sustainable capacity

2026-12-16 · Developer and Claude Code · Outcome: Accepted as a definition; the steady-state
criteria are not set, no code

## Job

[Issue #13](https://github.com/superhero/eventlog/issues/13) asks how to define and measure the
maximum sustainable capacity of the event log. The capacity benchmark measures useful
closed-loop workloads. It does not show the capacity of a host at saturation. The issue gives
no concurrency limit, rate, SLA or duration. [Issue #11](https://github.com/superhero/eventlog/issues/11)
(CPU and RAM profiles) uses this definition. Its follow-up comment adds two points: 4 writers
can be below saturation on a larger profile, and each rate has its own report.

## Findings

From the source of the capacity benchmark (RFC 0027):

1. **Writers.** A run permits 1 to 4 writers (`qa/capacity-core.js`). On a larger host, 4
   writers can be the limit before the database is.
2. **Windows.** A measurement window is 5 s by default and 15 s at most. A run stops at
   7200 s. A 15 s window does not show the effects of a checkpoint, a background job or the
   cache.
3. **Closed loop.** Each writer sends its next operation when the last one completes
   (`qa/capacity.js`). A slow response also slows the arrivals, so the queue delay does not
   show in the latency.
4. **Fixed aggregates.** The writers use four fixed aggregates, one for each writer, or one
   shared aggregate. The fixture has aggregates for 4 writers only. More writers need more
   aggregates, or they add contention that the workload did not ask for.
5. **Rates are separate.** Each measurement reports the committed events per second and the
   notifications in the window. The `lifecycle` workloads also finalize each event. The
   default report scope is "closed-loop producer, assignment and notification capacity; no
   consumer acknowledgment or drain".

These are limits of the scope. They do not show that a result is wrong, or that a host was
below saturation.

## Decision

The developer accepted the direction. This RFC defines the terms. The
steady-state criteria have no value yet.

### Four rates

Report each rate alone. One rate is not a measure of the others.

| Rate                | Counts                                                       |
| ------------------- | ------------------------------------------------------------ |
| Append and commit   | Events that the writers append and the database commits.     |
| Publish and assign  | Event publications, and the event assignments to a consumer. |
| Notification        | Notifications that the consumers receive.                    |
| Completed lifecycle | Events that a consumer confirms and finalizes.               |

### Two workloads

- **Closed loop (kept).** For the cost of each operation and the curves of concurrency.
  Permit more than 4 writers. Examine an adaptive sweep of the concurrency. Give each writer
  its own aggregate and group, unless the workload asks for contention.
- **Open loop (new).** The generator schedules arrivals at a fixed rate, independent of the
  responses, with a bounded queue. The record counts the offered, admitted, committed,
  completed, rejected and dropped work, and the errors. The latency starts at the scheduled
  arrival, and also at the send. So a stalled generator does not hide the queue delay.

### Steady-state criteria

A rate is sustainable only when a run holds it and meets all four criteria. Set each value
from a pilot, and commit it before the first measured run that it judges (SOP 0006).

| Criterion      | Measure                                                       | Value   |
| -------------- | ------------------------------------------------------------- | ------- |
| Duration       | The time that a run holds the rate, after a warm-up.          | not set |
| Backlog growth | The change of the open work over the held span.               | not set |
| Latency        | The percentiles from the scheduled arrival.                   | not set |
| Errors         | The rejected, dropped and failed work, as a share of offered. | not set |

### Rules for a claim

1. **Separate the scenarios.** Report the shared aggregate or group (serial on purpose) apart
   from the independent aggregates and groups (they can scale).
2. **Find the limit.** Sweep the load to find the saturation, then hold the candidate rates.
   Record what limits the run: the database, the generator, the event loop, the connections,
   the PIDs, the network or the storage. Measure the headroom of the generator. Use more
   generator processes if it is the limit.
3. **Lower bound only.** When a run meets the criteria, report the highest held rate as a
   lower bound of the sustainable capacity. When not, report the observed rate and its limit,
   with no claim of capacity. Do not claim a maximum when the run did not reach saturation.
4. **Keep the record.** Raw samples, the spread over repetitions, and the process time of each
   scenario (RFC 0064). The isolation and the resource record come from RFC 0061.

## What stays open

- The value of each criterion, from a pilot.
- The open-loop generator, and the writer limit above 4.
- The compare of reports from different profiles (issue #14) is a separate topic.
