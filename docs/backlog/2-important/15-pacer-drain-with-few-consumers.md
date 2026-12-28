As an operator, I want a due backlog to drain quickly after downtime also with few free
consumers, so that the due work is not late for hours.

Now only the step assigns due work, and after a round with no progress the pacer sleeps up to 0.1 s
(`consumer_queues_pace_sleep` in `lineage/0204`). Part B of RFC
0035 measured about 8 events each second for each free consumer: 10,000 rows with one
consumer took 20 minutes, and 100,000 rows take about 3.4 hours (computed). Issue #30 asks if
event-driven pacing removes this wait. The runs of 2026-12-12 and 2026-12-13 are not accepted
or rejected.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Event-driven
  pacing (issue #30, 2026-12-22)"; [issue #30](https://github.com/superhero/eventlog/issues/30)
- **Next step:** The subtask `pacer-drain-harness`.
- **Done when:** RFC 0035 records the decision of the developer on the design and on the runs
  of 2026-12-12 and 2026-12-13. If the design changes, a subtask holds the build, and a part B
  drain of cell 10000x1 on reserved CPUs records the new rate. Issue #30 changed this field on
  2026-12-22.
- **Estimate:**
  - Process time: the subtasks.
  - AI work: the subtasks.

Three values of the pacer wait for this decision, so that a setting does not get a value that
the design removes (RFC 0058, "Built: the remaining settings (2026-12-25)", "What waits"). When
the design is decided, give each value that stays its class of RFC 0058, by SOP 0016:

- **The round sleep,** 10 to 100 ms in `lineage/0204`: a build setting.
- **The run length,** `pacer.run_length_seconds`: it stays a runtime setting of the kind `RUN`
  (option B1).
- **The job schedule,** `* * * * *` in `lineage/0143`: a runtime setting in integer minutes that
  divide 60 (option (a)). It needs a new contract and a change of the job, which `make upgrade`
  does not do (RFC 0030).
