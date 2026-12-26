As the developer of this project, I want a busy cell of the instrument cost with a control in
its band, so that the choice of the `host` collector is also confirmed under load.

The measured busy run of RFC 0072 (receipt `10c5f9dd`, a window of 8 s, K = 40, sds-01
alone) had a control out of its band of ±500 µs for each read: CPU p25 -876, p75 602 µs. So
each state of the busy cell is `inconclusive` (rule 2). The collector `host` was chosen from
the idle cell (RFC 0072, "Decision on the collector").

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Control of the busy cell"
- **Started:** 2026-12-26
- **Next step:** Run the pilot of 12 quiet rows on sds-01, then the measured run, with the
  commands and the rules of "Control of the busy cell". The saved rows show that the position of a
  window in its row moves the control, and that 16 s with K = 80 stays out of the band. The
  cell now has 8 s with K = 160: the saved rows give -219 to 150 µs for it.
- **Done when:** a measured busy run has a valid control, and RFC 0072 gives the outcome of
  `host` in both units. Or the RFC shows that no window up to 32 s gives a valid control.
- **Estimate:**
  - Process time: about 45 minutes on sds-01, one run after the other (a row of 53 s at K = 40,
    RFC 0072, and about 2 s more for its `exec` window).
    - Pilot, 13 rows: about 13 minutes.
    - Measured run, 31 rows: about 30 minutes.
  - AI work: 20k to 50k tokens for the record of the two runs.

| Resource | Configured limit                     | Expected peak   | Observed use                      |
| -------- | ------------------------------------ | --------------- | --------------------------------- |
| CPU      | `4,12`, no quota                     | 2 logical CPUs  | about 1.1 cores (K = 40)          |
| RAM      | 1 GiB for the database, 2 GiB runner | about 330 MB    | 331 MB, the database (K = 40)     |
| Storage  | none                                 | below 1 GiB     | unknown                           |
| Time     | 30 and 60 minutes                    | 30 minutes      | 27 minutes for 31 rows (K = 40)   |
| I/O      | none                                 | none (no write) | 29 MB written in the run (K = 40) |
