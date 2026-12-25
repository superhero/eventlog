As the developer of this project, I want to know why the lifecycle has a stall early in a capacity
hold, so that a measured sweep can give a lower bound of the sustainable capacity.

The measured run of RFC 0065 (`be9b81d4`) held no rate. Its first hold, 284/s (`0.7K`), failed
with the database as its limit. It had a stall early in the hold. From 20 to 90 s after the
start of the warm-up, the finalizations decreased to 936 to 1,992 for each 10 s (2,840
offered). From 150 to 210 s they decreased to about 0.7 of the offered rate. After 210 s, the
finalizations kept the rate, but the open work did not drain (3,212 at the end). The CPU time
for each event was 6,817 µs, 2.2 times the 3,054 µs of the quiet pilot holds at 203/s. P2
holds 1 and 2 of the pilot had the same stall in the warm-up. The pilot held 203/s (`0.5K`) in
3 quiet holds, but that is not a measured lower bound.

- **Source:** [RFC 0065](../../canon/rfc/0065-sustainable-capacity.md), "Measured run
  (2026-12-23)", [issue #27](https://github.com/superhero/eventlog/issues/27)
- **Next step:** Find the cause of the stall, and why the CPU time for each event at 284/s is
  2.2 times that at `0.5K`. Read the per-second counts, the autovacuum times and the plans of
  the queue statements in one hold at 284/s. RFC 0073 is a probable cause: sessions kept
  sequential scans from an empty queue. It is fixed, so first run the hold again. Measure at the seeds after the narrowing of option A
  (RFC 0036, "OL3: revision of 2026-12-23, item 9 open again"): the pilot and `cap21-m1` used
  seeds in which `lifecycle-independent` had option A (RFC 0065, "Seeds of the pilot and the
  measured run").
- **Done when:** the cause of the stall is recorded in RFC 0065, and a measured sweep that
  starts at `0.5K` (with the committed values) gives a lower bound, or RFC 0065 records why
  `0.5K` is not held.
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

- **Notes** (RFC 0065, "More facts of the measured run"): `stats_before`, 60 s after the start
  of the warm-up, has no autovacuum and no analyze of `log` and `consumer_queues`, but the stall
  starts at 20 s. The decreases have a period of 60 s (`autovacuum_naptime`). The stall is only
  in the first one or two holds of each run at the new seeds. The run was at its memory limit
  (8,781 limit events, 166,551 file refaults).
