As the developer of this project, I want controlled comparisons of the memory size of the
benchmark database, so that the reference and each profile have a memory size from evidence.

Now each benchmark uses 1 GiB, and 25 of 28 runs of RFC 0061 were at the memory limit. A limit
event is not a proof of disk reads. The reports now give the memory facts as changes
(issue #16), and `MEMORY` sets the size of each target, but no run compared two sizes.

- **Source:** [RFC 0071](../../canon/rfc/0071-memory-calibration.md);
  [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), M6 and M20
- **Blocks:**
  - capacity-and-latency-on-reserved-cpus
- **Started:** 2026-12-22
- **Next step:** Do the runs of RFC 0071, "Commands", on `7,15` from a clean worktree at the
  commit of its revision of 2026-12-22: the image, the pilot of C, then set C, set S and set
  L. Record the results in RFC 0071, "Results". Continue at the first set that has no record
  there.
- **Done when:** the RFC gives, for each cell, the rate and its spread at 1 GiB and at one
  larger size with the same CPUs, settings and seed, the memory facts of each run, and the
  memory size of the capacity reference.
- **Estimate:**
  - Process time: about 2.0 hours, and two runs that are unknown. This item runs one run at a
    time. Other sessions can run 0 to 3 runs on the other pairs at the same time.
    - Adapter stage `images`: unknown, 1 run.
    - Pilot of C: unknown (a seed of 1,000,000 rows), 1 run, at most 30 minutes.
    - Set C: unknown, about 5 minutes each, 4 runs.
    - Set S: 551 s each (RFC 0070, entry 9), 4 runs: 37 minutes.
    - Set L: 399 s each (RFC 0070, entry 21), 4 runs: 27 minutes.
    - The adapter: about 2 minutes for each run, 13 runs: 26 minutes.
    - `make format` and `make lint`: about 4.3 minutes, 2 times: 9 minutes.
    - A set that runs again (R4): 28 to 45 minutes.
  - AI work: 150k to 300k tokens.

| Resource | Configured limit                | Expected peak                              | Observed use |
| -------- | ------------------------------- | ------------------------------------------ | ------------ |
| CPU      | `7,15`, no quota; runner 2 CPUs | 2 logical CPUs, and 2 of the runner        | unknown      |
| RAM      | 1 GiB and 4 GiB; runner 2 GiB   | 3.3 or 6.3 GiB on the host for one run     | unknown      |
| Storage  | none                            | about 10 GiB (L), 6 GiB for a cache volume | unknown      |
| Time     | 30 minutes each run             | 9.2 minutes (S)                            | unknown      |
| I/O      | none                            | L at 1 GiB: 31.8 GB read, 32.5 GB written  | unknown      |

- Keep the facts (limit events, reclaim, refaults, stall, I/O, OOM kills) apart from the
  interpretation (memory-sensitive, I/O-sensitive or inconclusive).
- A new OOM kill fails a run (issue #16). Limit events alone do not.
