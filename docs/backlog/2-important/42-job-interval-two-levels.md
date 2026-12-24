As the developer of this project, I want the cause of the two levels of `job-interval` found,
so that a net share of a job state is a valid result after the change of the edge reads.

Now the check run of RFC 0072 (receipt `0122c8c5`, at `feef42e`) has two levels: from row 4 to
row 8, the absolute share of each state is about two times that of rows 1 and 2. The control is
valid, because the level changes between rows, not in a row. The net medians are about two
times those of RFC 0070: `alter_job` 0.077 % against 0.037 %, `fixed_skip` 0.798 % against
0.384 % of one core. The largest net row of `fixed_skip` is 0.90 %, near the removal limit of
1 % ([RFC 0058](../../canon/rfc/0058-central-configuration.md), "Upper limits"). The run of
RFC 0070 at `dcca694` had one such row too (`fixed_skip`, row 8, 0.856 % absolute). So the
statement "net shares cross the change of the edge reads" is true by design only.

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Check run (stage 4,
  2026-12-23)" and "Change of the edge reads (stage 4, 2026-12-23)"
- **Next step:** Find in the rows of the two reports what changes between the levels (the
  frequency, the neighbors, the job runs). The meter reads no span counters, so a run that
  tests the frequency needs a span read at each window edge, as in the instrument steps.
  Before the next use of each step that `feef42e` changed and that did not run after it, smoke
  it with `BUDGET` or a small `SIZES`: `pace-window` (the `qa_micro_pace` of 9 arguments),
  `dead-letter-sort` and `event-id-reads` (the `counterDelta` paths), `watcher-idle`,
  `watcher-loop`, `event-id`, `due-drain` and `due-read` (the records with no span counters).
- **Done when:** RFC 0072 gives the cause of the two levels, or shows that a run on reserved
  CPUs with sds-01 alone has one level;
  and each step of the list above has a smoke with no error after `feef42e`.
- **Estimate:**
  - Process time: about 2 hours, and runs.
    - `make bench-micro STEP=job-interval` on sds-01: 14 minutes (RFC 0070), 1 to 2 runs.
    - The smokes: `pace-window` 6, `event-id` 22, `watcher-idle` 20 minutes (RFC 0070); the
      others with `BUDGET` or `SIZES=1`, unknown.
    - `make check`: about 25 minutes (RFC 0072, with 2 times `make lint`), 1 run if the method
      changes.
  - AI work: 150k to 300k tokens.

| Resource | Configured limit                 | Expected peak  | Observed use |
| -------- | -------------------------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota                 | 2 logical CPUs | unknown      |
| RAM      | 1 GiB                            | 1 GiB          | unknown      |
| Storage  | none                             | 6 GiB          | unknown      |
| Time     | 125 minutes for each adapter run | 60 minutes     | unknown      |
| I/O      | none                             | unknown        | unknown      |
