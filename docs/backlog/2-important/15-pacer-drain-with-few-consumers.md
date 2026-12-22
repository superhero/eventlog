As an operator, I want a due backlog to drain quickly after downtime also with few free
consumers, so that the due work is not late for hours.

Now each pacer round sleeps 0.1 s (`pg_sleep(0.1)` in
`lineage/0142-consumer-queues-pace.sql`), and only the step assigns due work. Part B of RFC
0035 measured about 8 events each second for each free consumer: 10,000 rows with one
consumer took 20 minutes, and 100,000 rows take about 3.4 hours (computed). Issue #30 asks if
event-driven pacing removes this wait. The runs of 2026-12-12 and 2026-12-13 are not accepted
or rejected.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Event-driven
  pacing (issue #30, 2026-12-22)"; [issue #30](https://github.com/superhero/eventlog/issues/30)
- **Next step:** The subtask `pacer-drain-baseline`.
- **Done when:** RFC 0035 records the decision of the developer on the design and on the runs
  of 2026-12-12 and 2026-12-13. If the design changes, a subtask holds the build, and a part B
  drain of cell 10000x1 on reserved CPUs records the new rate. Issue #30 changed this field on
  2026-12-22.
- **Estimate:**
  - Process time: the subtasks.
  - AI work: the subtasks.

The item `remaining-settings` also lists the sleep of the pacer round. Decide the design
first, so that a setting does not get a value that the design removes.
