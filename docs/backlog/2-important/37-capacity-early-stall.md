As the developer of this project, I want to know why the lifecycle stalls early in a capacity
hold, so that a measured sweep can give a lower bound of the sustainable capacity.

The measured run of RFC 0065 (`be9b81d4`) held no rate. Its first hold, 284/s (`0.7K`), failed
by the database limit, because of a stall early in the hold: from 20 to 90 s after the start,
the finalizations fell to about a third of the offered rate, and again at 140 to 210 s. After
that, the finalizations kept up. P2 holds 1 and 2 of the pilot had the same stall in the
warm-up. The pilot held 203/s (`0.5K`) in 3 quiet holds, but that is not a measured lower
bound.

- **Source:** [RFC 0065](../../canon/rfc/0065-sustainable-capacity.md), "Measured run
  (2026-12-23)", [issue #27](https://github.com/superhero/eventlog/issues/27)
- **Next step:** Find the cause of the stall: the first autovacuum or analyze of `log` and
  `consumer_queues`, or the warm-up. Read the per-second counts, the autovacuum times and the
  plans of the queue statements in one hold at 284/s. Compare with backlog item
  `queue-plans-after-empty-analyze`. Measure at the seeds after the narrowing of option A
  (RFC 0036, "OL3: revision of 2026-12-23, item 9 open again"): the pilot and `cap21-m1` used
  seeds in which `lifecycle-independent` had option A (RFC 0065, "Seeds of the pilot and the
  measured run").
- **Done when:** the cause of the stall is recorded in RFC 0065, and a measured sweep that
  starts at `0.5K` (with the committed values) gives a lower bound or the limit of the run.
- **Estimate:**
  - Process time: unknown. A hold of 600 s with its controls: about 13 minutes. A sweep from
    `0.5K`: about 60 minutes.
  - AI work: 200k to 400k tokens.

| Resource | Configured limit                             | Expected peak                                     | Observed use |
| -------- | -------------------------------------------- | ------------------------------------------------- | ------------ |
| CPU      | Database `4,12`, no quota. Generator `5,13`. | Database 2 logical CPUs. Generator below 0.1 CPU. | unknown      |
| RAM      | Database 1 GiB, no swap. Runner 2 GiB.       | Database 1 GiB. Runner below 1 GiB.               | unknown      |
| Storage  | none                                         | about 730 MB for each hold                        | unknown      |
| Time     | 7200 s for each run                          | 60 minutes                                        | unknown      |
| I/O      | none                                         | one flush for each commit at the least            | unknown      |
