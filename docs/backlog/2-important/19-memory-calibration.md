As the developer of this project, I want controlled comparisons of the memory size of the
benchmark database, so that the reference and each profile have a memory size from evidence.

Now each benchmark uses 1 GiB, and 25 of 28 runs of RFC 0061 were at the memory limit. A limit
event is not a proof of disk reads. The reports now give the memory facts as changes
(issue #16), and `MEMORY` sets the size of each target, but no run compared two sizes.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), M6 and M20
- **Blocks:**
  - capacity-and-latency-on-reserved-cpus
- **Next step:** Select one small and one larger cell from a pilot, such as
  `dead-letter-sort SIZES=1` and a capacity read with 1,000,000 rows. Write the validity and
  the diagnostic rules in an RFC before the measured runs.
- **Done when:** the RFC gives, for each cell, the rate and its spread at 1 GiB and at one
  larger size with the same CPUs, settings and seed, the memory facts of each run, and the
  memory size of the capacity reference.
- **Estimate:**
  - Process time: unknown. A pilot of each cell at 1 GiB gives the first value.
    - `make bench-micro STEP=dead-letter-sort SIZES=1`: about 57 minutes on reserved CPUs
      (RFC 0061), 2 runs (1 GiB and the larger size).
    - `make bench PROFILE=capacity ONLY=<cell>`: unknown, 2 runs.
  - AI work: 100k to 200k tokens.

| Resource | Configured limit | Expected peak    | Observed use |
| -------- | ---------------- | ---------------- | ------------ |
| CPU      | `4,12`, no quota | 2 logical CPUs   | unknown      |
| RAM      | 1 GiB, one more  | the limit        | unknown      |
| Storage  | none             | 6 GiB for a seed | unknown      |
| Time     | 7200 s each run  | unknown          | unknown      |
| I/O      | none             | unknown          | unknown      |

- Keep the facts (limit events, reclaim, refaults, stall, I/O, OOM kills) apart from the
  interpretation (memory-sensitive, I/O-sensitive or inconclusive).
- A new OOM kill fails a run (issue #16). Limit events alone do not.
