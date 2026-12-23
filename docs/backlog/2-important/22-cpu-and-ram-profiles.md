As the developer of this project, I want the capacity and the latency of the current code on
a matrix of CPU and RAM profiles, so that a result is not bound to one size of the database.

Now the capacity benchmark has one default profile of 0.5 CPU and 1 GiB. No target runs a
matrix of profiles. The capacity reference of main (RFC 0061, "Capacity reference R",
2026-12-23, class A) gives one reference size, not a matrix.

- **Source:** [RFC 0065](../../canon/rfc/0065-sustainable-capacity.md),
  [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md),
  [issue #11](https://github.com/superhero/eventlog/issues/11)
- **Approval:** needs the developer's approval of a wider reservation on sds-01 for the
  profile with 4 cores, or the developer drops that profile.
- **Next step:** Run the pilot matrix with `make bench PROFILE=quick` on the reserved CPUs,
  and propose the workloads of the larger stage.
- **Done when:** one report for each pilot profile exists, with the four rates of RFC 0065,
  the limit of each run and the effective limits, and the developer accepted the next stage.
- **Estimate:**
  - Process time: 20 minutes, and runs that are unknown.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - `make bench PROFILE=quick` on sds-01: unknown, 1 run for each pilot profile.
  - AI work: 200k to 400k tokens.

| Resource | Configured limit    | Expected peak | Observed use |
| -------- | ------------------- | ------------- | ------------ |
| CPU      | 1, 2 or 4 cores     | the profile   | unknown      |
| RAM      | 1 or 4 GiB          | the profile   | unknown      |
| Storage  | none                | unknown       | unknown      |
| Time     | 3600 s for each run | unknown       | unknown      |
| I/O      | none                | unknown       | unknown      |

Notes:

- **Pilot matrix:** 1, 2 and 4 cores; 1 and 4 GiB. First the cores at 4 GiB, then the RAM at a
  fixed CPU size, then selected pairs. Then a larger stage with the history workloads.
- **Conflict:** `bench.slice` has four cores (4-7,12-15), and the runner needs one of them
  (core 7). So the largest profile on this reservation is 3 cores. The profile with 4 cores
  needs a wider reservation.
- **CPU:** label the topology and the effective limits of each run: one thread of each core,
  or both threads, and a quota or no quota. Logical CPUs, quotas and cores are not the same
  unit. Where it is possible, compare one thread of each core with both threads of each core.
  Run the independent aggregates and groups apart from the contention workloads.
- **RAM:** two experiments. Fixed PostgreSQL settings show the effect of the RAM alone.
  Settings tuned to the profile, written in the record, show a real deployment. Control the
  data size, the cache state, the connections, the durability and the background jobs.
- **Memory limit:** a limit event alone does not show that a run reads from the disk. Record
  the reclaim, the refaults, the memory and I/O pressure, the cgroup I/O, the PostgreSQL
  buffers and the plv8 process memory. PostgreSQL I/O
  counters cannot tell a cache hit of the operating system from a disk read, so compare them
  with the counters of the operating system.
- **Pilot values:** the committed values of RFC 0065 (`qa/capacity-core.js`) are from one pilot
  of one profile: the database on `4,12` (2 logical CPUs, no quota, 1 GiB), the generator on
  `5,13`, and `bench.slice`. Each profile needs its own pilot values. `openRefusals` refuses a
  run whose CPU pairs, profile or slice do not match them.
- **Saturation:** 4 writers can be below saturation on a larger profile. Use the open-loop
  generator of RFC 0065. Report the append, assignment and completed lifecycle rates apart,
  with the latency, the backlog, the errors, the CPU for each event, the memory and the I/O.
  Claim a lower bound of capacity only when the run meets the criteria of RFC 0065.
- **Compare:** a profile compare is not a regression verdict (issue #14). The profiles on one
  host are resource profiles, not other machines or cloud instances. Another architecture or
  storage needs its own environment.
- **Repeat:** keep the raw data, the repetitions and the validity checks (SOP 0006). Record the
  real time of each profile (RFC 0064). Old reports stay as records, not as references.
