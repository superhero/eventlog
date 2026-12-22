# RFC 0071: Memory calibration

2026-12-22 · Claude Code · Outcome: rules set before the first measured run

## Job

Backlog item `memory-calibration`, [issue #27](https://github.com/superhero/eventlog/issues/27).
Compare the memory size of the benchmark database, 1 GiB and 4 GiB, with the same CPUs,
settings, seed and commit, on sds-01 with the CPUs reserved (SOP 0019). The result gives the
memory size of the capacity reference ([RFC 0061](0061-isolated-benchmark-host.md), M6, M8 and
M20).

## Facts that set the method

- Each benchmark uses 1 GiB now, and 25 of 28 runs of RFC 0061 were at the memory limit. A
  limit event is not a proof of disk reads.
- `memory.max` is set when the container is created, and SOP 0019 fails a run in which it
  changes. Thus 1 GiB and 4 GiB cannot alternate in one run without a harness change.
- The PostgreSQL settings stay the same (`shared_buffers` 128 MB). The added memory is page
  cache.
- Pilot of the micro cells: [RFC 0070](0070-full-micro-run-on-reserved-cpus.md), at 1 GiB on
  `4,12`, commit `dcca694`, with no neighbor. Reports:
  `.agents/benchmarks/micro/micro-full-<step>-2026-12-22a.json`.

| Step                 | Runtime | Limit events | File refaults | I/O read | I/O write | I/O stall | OOM kills |
| -------------------- | ------- | ------------ | ------------- | -------- | --------- | --------- | --------- |
| `attempt-checkpoint` | 551 s   | 2,459        | 64,733        | 0.27 GB  | 3.83 GB   | 0.2 %     | 0         |
| `aggregates`         | 399 s   | 205,984      | 7,754,496     | 31.76 GB | 32.53 GB  | 9.6 %     | 0         |

- The I/O stall is `io_pressure_some_us` of `environment.memory` over the runtime.
- In the 35 recorded runs (29 of RFC 0070, 6 of RFC 0061), the I/O stall is 1.3 % or less, or
  3.4 % or more.
- `aggregates` builds 10,000,000 events (log 3,426 MB, projection 1,877 MB). At 4 GiB this data
  does not fit in memory. Its result compares 1 GiB with 4 GiB, not a limit with no limit.
- `dead-letter-sort SIZES=1` takes 3,443 s for one run, thus 229 minutes for a set. Its facts
  (2,775 limit events, 103,916 file refaults, I/O stall 0.2 %) are in the class of
  `attempt-checkpoint`. It is not a cell.
- The capacity cell has no run on sds-01 in report format 2.

## Runs at the same time

- **Authority.** The developer, 2026-12-22: "but you can run some of these in paralllel no? I
  mean what's the point with running them in isolation if we can't rely on simultanious tests
  taking place at the same time?"
- **CPUs.** This item uses `7,15`, with no quota and `bench.slice`. `7,15` are the two threads
  of one core (`thread_siblings_list`, read on 2026-12-22). Other sessions use `4,12`, `5,13`
  and `6,14`. The runner uses `0-3,8-11`, which is not reserved.
- **This item runs one run at a time.** All runs of this item are on `7,15`.
- **Shared parts.** A neighbor can change these parts. The facts of each run show them.

| Shared part                         | What it can do                                                         | What shows it                                                                                   |
| ----------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Core (SMT), L1, L2                  | Nothing: each pair is one whole core.                                  | The CPU list in effect, the start gate (5 %).                                                   |
| L3 cache, memory bandwidth          | Slower code while a neighbor is busy. Equal for 1 GiB and 4 GiB.       | Only the repeat ratios and the controls. sds-01 has no `perf`.                                  |
| Turbo and temperature (one package) | Less frequency with more busy cores. A thermal throttle is not steady. | `frequency_khz`, `thermal_throttle` and `cpu_stat` of the receipt.                              |
| Disk (one NVMe)                     | Not equal: 1 GiB reads more from the disk. A set does not cancel this. | `io.pressure` and `io.stat` of the database, the host I/O pressure and `diskstats` (command 5). |
| Docker daemon, image tag            | A neighbor at another commit builds the image again and moves the tag. | `image.built`, `image.id` and `image.commit` of the receipt (V3).                               |
| Runner (`0-3,8-11`)                 | The load generator of a capacity run waits for a CPU.                  | `cpu_pressure` and `cpu_stat` of the runner in the receipt, before and after.                   |
| Host RAM                            | Below the need, the kernel reclaims the cache of each container.       | `MemAvailable` before and after (command 5).                                                    |

- This item is also a neighbor: the pilot of `aggregates` at 1 GiB read 31.8 GB and wrote
  32.5 GB in 399 s.
- The load gate stays `--max-load 8`. A refused start waits. The gate does not change.
- Start a run only when the disk of `/var/lib/docker` has more than 50 GiB free.

## Cells

| Cell | Run                                                             | Judged measures                                                                                                                                                                   |
| ---- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S    | `make bench-micro STEP=attempt-checkpoint`                      | `none_median_us` of `attempt_checkpoint_item` and of `attempt_checkpoint_confirm`, and `without_median_us` of `attempt_checkpoint_tax`.                                           |
| L    | `make bench-micro STEP=aggregates`                              | In `aggregates_reads.10000000`: `build_seconds`, and `median_ms` of each of the 5 reads (`roots_first`, `roots_page_100`, `timeline_short`, `timeline_typical`, `timeline_long`). |
| C    | `make bench PROFILE=capacity ONLY=ongoing-read-history-1000000` | For 1, 2 and 4 writers: the median of `committed_events_per_second` over the 3 repetitions. For this read workload, the value is the read rate.                                   |

- S is the small cell: at the limit, with almost no reclaim.
- L is the large micro cell. The reclaim comes from the build of 10,000,000 events. Its append
  rounds use small tables, so the appends are recorded and not judged.
- C is the capacity read with 1,000,000 rows. It decides the reference. C runs alone in its
  run, so `environment.memory` holds the facts of that cell.
- No cell has 10,000,000 rows in a capacity run.

## Set

- A set is four runs of one cell, one after the other, on `7,15`, at the commit of these
  rules: A1, B1, B2, A2. A is 1 GiB (the default). B is 4 GiB. Swap is 0.
- A set cancels a load that is steady in the set, and a linear drift. It does not cancel a
  neighbor that starts or stops in the set.
- Order of the sets: the pilot of C (not measured, it builds the seed), set C, set S, set L.

## Validity of one run

- **V1** (SOP 0019): the status is not `failed`, no environment problem, `reserved` at the start
  and the end, the CPU list `7,15` and `memory.max` as asked, swap 0, the start gate passed, and
  no new OOM kill.
- **V2:** the commit is the commit of these rules, with a clean tree. A micro report has
  `commit` and `dirty`. A capacity report has none, so use `commit` of the receipt.
- **V3:** `image.commit` of the receipt is the commit of these rules, and the image ID of the
  database container is `image.id` of the receipt. Record `image.built`.
- **V4** (micro): each control of the step is 0.98 to 1.02 (SOP 0006).
- **V5** (capacity): no error, `cache.templates_built` is empty, and a metric with a flag is not
  valid (`flagRules`, SOP 0006).
- A run that is not valid makes its set not valid. Never replace one run of a set.

## Ratios of each judged measure

- **E1** = B1/A1 and **E2** = B2/A2 are the effect of the memory.
- **N_A** = A2/A1 and **N_B** = B2/B1 are the repeat ratios. They are the control for a
  neighbor, with V4.
- The noise **n** is the larger of |N_A - 1| and |N_B - 1|.
- The resolution **r** is 0.05 for a micro measure and 0.10 for a capacity rate. Both are
  provisional. Sources: the control range of a micro step is 2 %, and the second run of `batch`,
  a run alone with no neighbor, gave 0.991 to 1.009 (RFC 0070). It was not a rerun by the
  rule. SOP 0006 gives about 10 % between capacity runs.
- **Direction.** "B faster" is E below 1 for a time (S and L), and E above 1 for a rate (C).

## Result of a set, for each judged measure

- **R1, an effect:** E1 and E2 are on the same side of 1, and each differs from 1 by more than n
  and more than r.
- **R2, equally fit:** no effect, and n is r or less.
- **R3, not resolved:** no effect, and n is more than r. A neighbor disturbed the set, or the
  measure does not repeat.
- **R4:** when a measure is not resolved, or the set is not valid, run the whole set again one
  time. Judge the second set alone. Record both sets.
- **R5,** after two sets that are not resolved: if |N_B - 1| is r or less and |N_A - 1| is more
  than r in both sets, the measure does not repeat at 1 GiB. Otherwise the measure is "not valid
  in 2 sets".

## Facts, apart from the interpretation

- **Facts of each run,** in one table: limit events, file refaults, `pgscan`, `pgsteal`, I/O read
  and write bytes, the I/O stall, the memory stall (`memory_pressure_some_us` over the runtime),
  `memory_peak` of `environment.memory.end`, and OOM kills.
- The runtime is from `benchmark_started_at` to `completedAt` of the receipt.
- The facts of a run cover the life of the container, with the seed. For C, record also
  `database_resources` of each measurement.
- **Neighbor facts of each run,** with no limit: the labeled containers on the other pairs at
  the start and the end, the busy share of each other pair and of `0-3,8-11`, the frequency, the
  thermal counters, the host I/O pressure, the disk bytes less the bytes of the database,
  `MemAvailable`, and the runner pressure. They name a probable cause. They do not make a run
  valid or not valid.
- An effect that was measured with a neighbor on the host has the label "with neighbors". Its
  size is not a reference for a run alone (RFC 0064). Its class stays.

## Interpretation of a cell

From its judged measures, the first class that applies:

1. **memory-sensitive:** one measure has an effect with B faster, and B has fewer file refaults
   and fewer read bytes than A in both pairs (B1 with A1, B2 with A2). Or one measure does not
   repeat at 1 GiB (R5).
2. **inconclusive:** one measure is not valid in 2 sets, or has an effect with B slower, or has
   an effect with B faster without fewer file refaults and fewer read bytes in both pairs.
3. **I/O-sensitive:** each measure is equally fit, and the I/O stall is 2 % or more of the
   runtime at A and at B.
4. **not sensitive:** each measure is equally fit, and the I/O stall is below 2 %.

Basis of 2 %: the gap from 1.3 % to 3.4 % in the 35 recorded runs.

## Decision rule

The reference is one run with one memory size.

- C is memory-sensitive: the capacity reference uses 4 GiB.
- C is not sensitive or I/O-sensitive: the reference keeps 1 GiB, the smallest sufficient size
  (RFC 0064).
- C is inconclusive: the evidence gives no size. Set `Stopped`, with the options for the
  developer.
- Limit of the rule: no cell of 10,000,000 rows was measured in a capacity run.
- `MEMORY` of `make bench-micro` stays 1. If a design ratio of S or L at B is outside its p25 to
  p75 at A in both pairs, the record names the class of step that needs 4 GiB.
- The record corrects M6, M8 and M20 of RFC 0061 to the result.

## Commands

Run each command from a clean worktree at the commit of these rules. `<o>` is
`--cpuset 7,15 --cgroup-parent bench.slice --max-load 8 --timeout 30 --deadline 45`. The `make`
line is the definition of the run. The adapter line is the same run.

1. Build the image: `node .agents/qa/swarm.js images`. The output must name sds-01.
2. Pilot of C, not measured (the `make` line, then the adapter line):

   ```sh
   make bench PROFILE=capacity ONLY=ongoing-read-history-1000000 \
     CPUSET=7,15 CGROUP_PARENT=bench.slice MEMORY=1
   node .agents/qa/swarm.js bench mem-c-pilot-2026-12-22 --profile capacity \
     --only ongoing-read-history-1000000 --memory 1 <o>
   ```

3. Set C: the run of command 2, four times, with `--memory` 1, 4, 4, 1 and the names
   `mem-c-a1-2026-12-22`, `mem-c-b1-2026-12-22`, `mem-c-b2-2026-12-22`, `mem-c-a2-2026-12-22`.
4. Set S, then set L, with the same order of sizes and the names `mem-s-*` and `mem-l-*`. L is
   the same with the step `aggregates`.

   ```sh
   make bench-micro STEP=attempt-checkpoint CPUSET=7,15 CGROUP_PARENT=bench.slice MEMORY=1
   node .agents/qa/swarm.js micro attempt-checkpoint mem-s-a1-2026-12-22 --memory 1 <o>
   ```

5. If the adapter does not record these values, read them before each run, one time in the
   run, and after the run. Keep the output in `.agents/benchmarks/memory-calibration/`.

   ```sh
   ssh sds-01 'date -Is; cat /proc/pressure/io /proc/pressure/memory;
     grep -w nvme0n1 /proc/diskstats; grep MemAvailable /proc/meminfo;
     df -B1 --output=avail /var/lib/docker /tmp;
     docker inspect $(docker ps -q --filter label=eventlog.qa.run)
       --format "{{.Name}} {{.HostConfig.CpusetCpus}} {{.Image}}"'
   ```

6. For C, show that only the memory differs:

   ```sh
   make bench-compare MODE=profile VARY=memory_bytes REFERENCE=<report a1> REPORT=<report b1>
   ```

7. A set that runs again has `r` at the end of each name.

## Not measured

- No cell of 10,000,000 rows in a capacity run (the decision of 2026-12-22).
- No direct counter of the L3 cache or the memory bandwidth.

## Revision of 2026-12-22, before the first run

The coordinator decided this revision on 2026-12-22, before the first measured run. It
replaces V2 and V3. The other rules do not change.

- **Reason.** The adapter for runs at the same time refuses a run at the commit of the first
  rules (`ad9f9a2`), because that commit does not read `QA_POSTGRES_IMAGE`. Commit `1bf35b7`
  adds the read. The adapter also gives each set of image inputs its own tag
  (`eventlog-qa-postgres:in-<hash>`). Thus `image.commit` of the receipt is the commit that
  built the image first, not the commit of the run, and V3 cannot use it.
- **V2, revised:** the commit of the run is the commit of this revision, which contains
  `1bf35b7`, with a clean tree. A micro report has `commit` and `dirty`. A capacity report has
  none, so use `commit` of the receipt.
- **V3, revised:** `image.image_inputs` of the receipt is the hash of the image inputs of the
  run, and the image ID of each database container (`database_containers` of the receipt) is
  `image.id`. Record `image.built`.
- "The commit of these rules" in "Set" and "Commands" is the commit of this revision.

## Results

No measured run yet.
