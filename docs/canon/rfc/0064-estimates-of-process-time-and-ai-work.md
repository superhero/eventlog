# RFC 0064: Estimates of process time and AI work

2026-12-15 · Developer and Claude Code · Outcome: Accepted; `docs/backlog/README.md` has the
rule

## Job

[Issue #10](https://github.com/superhero/eventlog/issues/10) asks for a better `Estimate` in
the backlog items. Now `Estimate` gives a total time and one line for each part of the work.

## Findings

1. **Two kinds of work have one unit.** An item can give "2 days" with parts that mix code,
   benchmark runs and the record. The time of an AI agent and the runtime of a command are
   not the same quantity.
2. **A process runtime can be measured.** A make target or a benchmark run has a runtime
   that a log, a receipt or a report shows. A second run on the same host gives a similar
   value.
3. **AI work has no measured basis.** Its cost is in tokens, and the hours depend on the
   agent and the session. A range is the most that an estimate can give.
4. **A benchmark run also needs resources.** CPU, RAM, storage and I/O decide where a run
   can go and what else can run at the same time. The items do not give them now.

## Decision

The developer accepted the direction on issue #10.

1. **`Estimate` has two parts:**
   - **Process time:** the runtime of each command, measured where possible. Name the source
     of a measured value: a report, a receipt or an RFC. A value with no record is
     "unknown".
   - **AI work:** a token range, for example "60k to 120k tokens".
2. **Resource table.** An item that plans benchmark runs adds one table, with one row for
   each resource: CPU, RAM, storage, time and I/O. The columns are the configured limit, the
   expected peak and the observed use. A value with no record is "unknown". Use the smallest
   allocation that is sufficient.
3. **Migration.** An item changes to the new form when someone works on it. Measured process
   times stay.

## Additions (2026-12-16)

A review of the work for issues #8 and #10 to #18 found two gaps.

1. **Parallel runs.** Give the serial time (the sum of the runtimes) and the elapsed time
   (the wall time from the first start to the last end) apart. Name the number of runs at
   the same time. Runs at the same time share the CPUs, so a runtime from a parallel run is
   not a reference for a run alone.
2. **Real token use.** When an item is done, record the tokens that the work used, from the
   usage record of the session, in the RFC or the commit that finishes the item. A value
   with no record is "unknown".

## First observed references (2026-12-15)

Clean `main` at `d48c637`, on the workstation (4 CPUs, Intel Core i5-4670, 30 GiB RAM), run
one after the other.

| Command       | Runtime | Result                              |
| ------------- | ------- | ----------------------------------- |
| `make format` | 71 s    | passed                              |
| `make lint`   | 145 s   | passed                              |
| `make check`  | 315 s   | failed: the flaky test of the pacer |
| `make check`  | 589 s   | passed, the second run              |

A failed `make check` stops at its first error, so its runtime is not a full run. Use about
10 minutes for one `make check` on this host.
