As the developer of this project, I want the open parts of the memory calibration measured, so
that the micro steps with large data and the large capacity cells have a memory size from
evidence.

Now RFC 0071 gives the capacity reference 1 GiB from a read with 1,000,000 rows. Cell L
(`aggregates`, 10,000,000 events) is inconclusive: in two sets the batch control at 4 GiB was
0.975 to 0.978, and at 1 GiB 0.983 to 1.007. Cell S is memory-sensitive by R5 only, and R5
does not separate the memory size from a drift over the set A, B, B, A.

- **Source:** [RFC 0071](../../canon/rfc/0071-memory-calibration.md), "Decision"
- **Next step:** Find in the raw rounds of the L reports why the batch control of `aggregates`
  is low at 4 GiB, and write the rules of the new sets in RFC 0071 before a run: a new set L,
  a set S in the order B, A, A, B, and a cell of 10,000,000 rows.
- **Done when:** RFC 0071 gives a valid set L, a set S in the order B, A, A, B, and the result
  of a cell of 10,000,000 rows, each by the rules of RFC 0071, or the reason that one of them
  cannot be valid with this method.
- **Estimate:**
  - Process time: about 84 minutes, and the cell of 10,000,000 rows, which is unknown.
    - Set L: 380 to 474 s for each run (RFC 0071), 4 runs: 31 minutes.
    - Set S: 552 to 602 s for each run (RFC 0071), 4 runs: 40 minutes.
    - A cell of 10,000,000 rows: unknown, a seed of about 10 minutes, 4 runs and a pilot.
    - The adapter: about 1 minute for each run, 13 runs: 13 minutes.
  - AI work: 200k to 400k tokens.

| Resource | Configured limit              | Expected peak                             | Observed use |
| -------- | ----------------------------- | ----------------------------------------- | ------------ |
| CPU      | one reserved pair, no quota   | 2 logical CPUs, and 2 of the runner       | unknown      |
| RAM      | 1 GiB and 4 GiB; runner 2 GiB | 6.3 GiB on the host for one run           | unknown      |
| Storage  | none                          | about 10 GiB (L), 6 GiB for each new seed | unknown      |
| Time     | 30 minutes each run           | 10 minutes (S)                            | unknown      |
| I/O      | none                          | L at 1 GiB: 30.5 GB read, 32.4 GB written | unknown      |
