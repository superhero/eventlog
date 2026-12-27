As the developer of this project, I want the capacity and the latency of the current code on
a matrix of CPU and RAM profiles, so that a result is not bound to one size of the database.

Now the pilot matrix is done, with valid reports for its 6 profiles (RFC 0065, "Results of the pilot
matrix"). Independent work gains 1.74 with 2 cores and 2.29 with 3. The RAM makes no difference with
small data. The developer has not decided the next stage.

- **Source:** [RFC 0065](../../canon/rfc/0065-sustainable-capacity.md),
  [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md),
  [issue #11](https://github.com/superhero/eventlog/issues/11)
- **Started:** 2026-12-26
- **Next step:** The developer decides the proposal of RFC 0065: keep 1, 2 and 3 cores, drop 4 cores
  on this host, and make one full pilot when the size of a real deployment is known.
- **Done when:** each of the 6 pilot profiles has its reports, with the four rates of RFC 0065,
  the limit of each run and the effective limits, and the developer accepted the next stage.
- **Estimate:**
  - Process time: 3.1 hours serial, in two cycles.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - S, the seeds: 15 minutes, 1 run.
    - K, the closed loop of independent work: 3 minutes, 12 runs.
    - O, the open-loop pilot: 8 minutes, 6 runs.
    - Q, `PROFILE=quick`: 11 minutes, 6 runs. The sources are in RFC 0065.
  - AI work: 200k to 400k tokens.

| Resource | Configured limit            | Expected peak                           | Observed use |
| -------- | --------------------------- | --------------------------------------- | ------------ |
| CPU      | 1, 2 or 3 cores, no quota   | the profile, and below 1 CPU for `7,15` | 5.1 CPUs     |
| RAM      | 1 or 4 GiB, generator 2 GiB | the profile                             | unknown      |
| Storage  | none, 50 GiB free           | about 10 GB in the volume `profiles`    | 8.1 GB       |
| Time     | 3600 s for each run         | 15 minutes                              | 13 minutes   |
| I/O      | none                        | unknown                                 | unknown      |

Notes:

- **Pilot matrix:** 1, 2 and 3 cores with 4 GiB, 2 cores with one thread each and 4 GiB, and 1 and 2
  cores with 1 GiB. Then a larger stage with the history workloads.
- **4 cores, open:** `bench.slice` has four cores (4-7,12-15), and the generator needs one of them
  (core 7). So the largest profile on this reservation is 3 cores.
- **Open for the larger stage:** the PostgreSQL settings tuned to the profile. The harness has no
  option for them.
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
- **Pilot values:** the committed values of RFC 0065 (`qa/capacity-core.js`) are from one profile:
  the database on `4,12` with 1 GiB, and the generator on `5,13`. `openRefusals` refuses a
  measured run on another profile. `PILOT=1` runs it with no committed value, and gives no
  verdict. A sustainable rate of a profile needs its own full pilot and its own committed values.
- **Saturation:** 4 writers can be below saturation on a larger profile. Use the open-loop
  generator of RFC 0065. Report the append, assignment and completed lifecycle rates apart,
  with the latency, the backlog, the errors, the CPU for each event, the memory and the I/O.
  Claim a lower bound of capacity only when the run meets the criteria of RFC 0065.
- **Compare:** a profile compare is not a regression verdict (issue #14). The profiles on one
  host are resource profiles, not other machines or cloud instances. Another architecture or
  storage needs its own environment.
- **Repeat:** keep the raw data, the repetitions and the validity checks (SOP 0006). Record the
  real time of each profile (RFC 0064). Old reports stay as records, not as references.
