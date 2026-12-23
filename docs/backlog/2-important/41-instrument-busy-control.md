As the developer of this project, I want a busy cell of the instrument cost with a control in
its band, so that the choice of the `host` collector is also confirmed under load.

The measured busy run of RFC 0072 (receipt `10c5f9dd`, a window of 8 s, K = 40, sds-01
alone) had a control out of its band of ±500 µs for each read: CPU p25 -876, p75 602 µs. At
4 s the quiet control of the pilot was p25 -1,474, p75 1,373 µs. So each state of the busy
cell is `inconclusive` (rule 2). The collector `host` was chosen from the idle cell
(RFC 0072, "Decision on the collector").

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Measured runs (stage 3,
  2026-12-23)" and "Decision on the collector"
- **Next step:** Find the window that puts the control in its band. The band is fixed at
  ±500 µs for each read. The spread of the control decreases with a longer window: the p25 went
  from -1,474 µs at 4 s to -876 µs at 8 s, so 16 s can stay at the edge. Try 16 s with K = 80
  in a pilot of quiet rows only, with sds-01 alone. The harness has no mode of quiet rows only
  (`NEIGHBOR_MODES` in `qa/instrument-steps.js`), so that pilot needs code first.
- **Done when:** a measured busy run has a valid control, and RFC 0072 gives the outcome of
  `host` in both units. Or the RFC shows that no window up to 32 s gives a valid control.
- **Estimate:**
  - Process time: a busy run of 31 rows at 16 s: about 55 minutes (31 rows of about 104 s,
    from the run of 8 s: 31 rows in 27 minutes). 1 pilot of quiet rows, about 25 minutes.
    `make check`: about 25 minutes with 2 times `make lint` (RFC 0072, "Record of the item"),
    1 run.
  - AI work: 100k to 250k tokens.

| Resource | Configured limit                     | Expected peak   | Observed use |
| -------- | ------------------------------------ | --------------- | ------------ |
| CPU      | `4,12`, no quota                     | 2 logical CPUs  | unknown      |
| RAM      | 1 GiB for the database, 2 GiB runner | about 300 MB    | unknown      |
| Storage  | none                                 | below 1 GiB     | unknown      |
| Time     | 125 minutes for each adapter run     | 55 minutes      | unknown      |
| I/O      | none                                 | none (no write) | unknown      |
