# ADR A09: Benchmarks report isolated and overall results

Status: Accepted · 2026-11-18 · Revised 2026-11-28 (RFC 0033), 2026-11-29 (quick profile, control scope),
2026-12-16 (environment record, SOP 0019)

## Context

A whole write includes many steps, and the rest of the write changes over time. A step's
gain, measured only as a share of the whole write, shrinks or grows with the rest of the
write. Other processes on the same machine also move the overall result more than a small
step does. The validator cache showed this: no difference in whole writes, but validation
about 1.2 times faster in isolation (RFC 0016).

## Decision

- A benchmark of a change reports two results:
  - **Isolated:** the changed step alone, compared against the alternative design.
  - **Overall:** the effect on whole writes.
- A change is judged first on its isolated result. The overall result shows whether the
  step matters to the whole write today, and whether the change costs something elsewhere.
- Measurements are warm. A cold start happens once in each session and is not measured,
  unless the benchmark measures the cold start.
- Designs are compared under the same conditions, alternated in the same run where
  possible. Each comparison records an error margin. A difference inside the margin means
  that both designs are equally fit, or equally unfit.
- The kind of change decides which results are needed:
  - **Write-path cost** (an index, a trigger, a check): the isolated result, but only
    when its seed holds what the step reads. Otherwise the seed is extended first.
  - **Read plans:** plans and buffers on seeds of realistic size and value distribution.
  - **Concurrency** (locks, assignment, timeouts): the overall result with several writers.
  - **An index:** both the isolated write cost and the read plans.
- Every new isolated comparison has a control design, which runs the same setup but
  changes nothing. The run is valid only when the control shows no difference. The
  comparisons made before RFC 0033 have no control.
- Each benchmark report records its environment: the limits in effect, the isolation of its
  CPUs, and the counters of the database at the start and the end. A run whose record differs
  from the limits asked, or lacks a mandatory counter, is not valid (RFC 0061, SOP 0019).

## Consequences

An isolated gain is not dismissed because the overall result shows no difference. Each
benchmark RFC lists the results that its kind of change needs. The overall run is needed
for concurrency, not for each comparison. Before a merge, a quick overall run, one sample
of each cell, is compared with the last full run of the main branch: it finds errors and
large regressions in the workloads that no comparison covered. The full run, three samples
of each cell, runs on a schedule and for a release. A single sample also gives false
alarms when other sessions load the machine (RFC 0033), so a flagged cell is sampled
again before it counts. SOP 0006 has the procedure.
