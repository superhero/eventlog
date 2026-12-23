As the developer of this project, I want to decide what a latency result on sds-01 needs, so
that a failure of the latency smoke from a slow WAL flush has a known meaning.

The database of the latency smoke shares the disk of sds-01 with other work. In search run L1,
S2 and the test of the checkpoint before each window, the late commits waited for the flush of
the WAL (`IO:WalSync`, H1). The test of the checkpoint before each window does not support the
hypothesis of full-page images after the copy. The cause of the slow flushes is open. The
latency smoke can fail again while a WAL flush stalls.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "Questions for the
  developer", M21, and "Test of the checkpoint before each window";
  [issue #27](https://github.com/superhero/eventlog/issues/27)
- **Next step:** The developer decides M21 of RFC 0061. The options: (a) A latency reference
  only with no other run on sds-01. (b) A disk of its own for the database (a change on
  sds-01). (c) A label for each latency result with neighbors as an upper bound.
  Recommendation: (c) for the daily runs, and (a) for a reference.
- **Done when:**
  - RFC 0061 records the decision of M21, and SOP 0019 has the rule that follows from it.
  - The cause of the slow WAL flushes is recorded in RFC 0061, or the RFC records why the
    decision makes the cause search unnecessary.
- **Estimate:**
  - Process time: unknown. It depends on the decision. A latency run takes about 13 minutes.
  - AI work: 100k to 300k tokens.

| Resource | Configured limit                                                                         | Expected peak                          | Observed use |
| -------- | ---------------------------------------------------------------------------------------- | -------------------------------------- | ------------ |
| CPU      | Database `4,12` or another pair, no quota. Generator on its own pair (`--runner-cpuset`) | Database 2 logical CPUs                | unknown      |
| RAM      | Database 1 GiB, no swap                                                                  | Database 1 GiB                         | unknown      |
| Storage  | none                                                                                     | below 1 GiB                            | unknown      |
| Time     | 20 minutes for each latency run                                                          | 13 minutes for each latency run        | unknown      |
| I/O      | none                                                                                     | one flush for each commit at the least | unknown      |
