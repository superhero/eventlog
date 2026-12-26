As the developer of this project, I want the open parts of the memory calibration measured, so
that the micro steps with large data and the large capacity cells have a memory size from
evidence.

Now RFC 0071 gives the capacity reference 1 GiB from a read with 1,000,000 rows. Cell L
(`aggregates`, 10,000,000 events) is inconclusive, because its method could not judge a control of
2 %. Cell S is memory-sensitive by R5 only, and two causes that are not the memory size explain
that. The methods are changed, and the rules of the new sets are written. No new set has run.

- **Source:** [RFC 0071](../../canon/rfc/0071-memory-calibration.md), "Follow-up (2026-12-26)"
- **Started:** 2026-12-26
- **Next step:** Run the commands of RFC 0071, "Commands of the follow-up", on sds-01 with no other
  QA run: the pilot and set H (10,000,000 rows), set L, then set S (B, A, A, B). Judge each set by
  the rules, and write the result in RFC 0071.
- **Done when:** RFC 0071 gives a valid set L, a set S in the order B, A, A, B, and the result
  of a cell of 10,000,000 rows, each by the rules of RFC 0071, or the reason that one of them
  cannot be valid with this method.
- **Estimate:**
  - Process time: about 1.9 hours, and up to 107 minutes more for second sets (R4).
    - Pilot and set H: about 17 minutes (the seed: 227 to 232 s, 2026-12-26).
    - Set L: 11 to 13 minutes for each run (an estimate from RFC 0071), 4 runs: 52 minutes.
    - Set S: 552 to 602 s for each run (RFC 0071), and a vacuum in each round, 4 runs: 45 minutes.
    - These times include the adapter: about 1 minute for each run, 13 runs.
  - AI work: 60k to 120k tokens for the runs and the record.

| Resource | Configured limit                        | Expected peak                                              | Observed use |
| -------- | --------------------------------------- | ---------------------------------------------------------- | ------------ |
| CPU      | one reserved pair, no quota; H: 2 pairs | 2 logical CPUs, and 2 of the runner                        | unknown      |
| RAM      | 1 GiB and 4 GiB; runner 2 GiB           | 6.3 GiB on the host for one run                            | unknown      |
| Storage  | none                                    | about 10 GiB (L), about 14 GiB (H)                         | unknown      |
| Time     | 30 minutes each run                     | 13 minutes (L)                                             | unknown      |
| I/O      | none                                    | L at 1 GiB: 30.5 GB read, 32.4 GB written, and more rounds | unknown      |
