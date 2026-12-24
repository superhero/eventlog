# RFC 0071: Memory calibration

2026-12-22 · Claude Code · Outcome: the capacity reference keeps 1 GiB (C is I/O-sensitive).
S is memory-sensitive by R5, with neighbors, cause not shown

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
- **Note of 2026-12-22, during set 1 of S.** Commit `96d5730` of another session changed the text
  of the sources of r in "Ratios of each judged measure". The change: the second run of `batch`
  in RFC 0070 was a run alone, not a rerun by the rule. The value of r did not change.

## Results

All runs are on `7,15` with `bench.slice`, at commit `3848986` (the revision), tree clean, the
image `eventlog-qa-postgres:in-fc1d26474a3a9171`, `image.built` false in each run. Each report
is `.agents/benchmarks/micro/<run>.json` or `.agents/benchmarks/capacity/<run>.json`. Each run
has `reserved` at the start and the end, the start gate passed, swap 0, `memory.max` as asked,
and no OOM kill. The image ID of each database container is `image.id`.

### Order and runs

- The real order was: set S, set L, the pilot of C, set C, set L again, set S again. "Set" gives
  the order pilot of C, set C, set S, set L. The adapter refused the pilot of C at 18:09 and at
  18:52, because a `bench` run of another session was live on `5,13` (SOP 0019, "Runs at the
  same time", rule 3). The coordinator allowed the micro sets in that time. No rule uses the
  order between the sets, and each set is judged alone.
- The adapter `images` stage did not run: it does not start while other QA runs are on the
  host. The image existed with the same inputs hash.
- A smoke run, not measured: `mem-smoke-2026-12-22` (`micro validation`).
- With neighbors, the adapter skipped the load gate (`load_gate.skipped`). The busy gate of
  `7,15` passed in each run. The C runs had no neighbor, and the load gate passed.
- The load gate with neighbors is not the rule of "Runs at the same time" in this RFC. SOP 0019,
  "Runs at the same time", rule 8 replaced it with the busy share of the CPUs of the run. Rule 8
  is in `d0e56e4` (17:51, before the first start at 18:09).
- The load gate refused two starts before a benchmark started (load 10.4 and 12.0 at 19:07).
  They are waits, not runs.

### Cell C (decides the reference)

| Writers | A1     | B1     | B2     | A2     | E1    | E2    | N_A   | N_B   | n     | Result         |
| ------- | ------ | ------ | ------ | ------ | ----- | ----- | ----- | ----- | ----- | -------------- |
| 1       | 2779.8 | 2789.2 | 2765.6 | 2760.8 | 1.003 | 1.002 | 0.993 | 0.992 | 0.008 | R2 equally fit |
| 2       | 3912.4 | 3984.8 | 3949.4 | 3925.2 | 1.019 | 1.006 | 1.003 | 0.991 | 0.009 | R2 equally fit |
| 4       | 5229.4 | 5227.6 | 5208.4 | 5207.8 | 1.000 | 1.000 | 0.996 | 0.996 | 0.004 | R2 equally fit |

- The values are the median of `committed_events_per_second` over 3 repetitions. The spread is
  the minimum to the maximum of the 3 repetitions of each run:

| Writers | A1               | B1               | B2               | A2               |
| ------- | ---------------- | ---------------- | ---------------- | ---------------- |
| 1       | 2674.8 to 2788.8 | 2646.8 to 2810.6 | 2687.0 to 2766.6 | 2681.0 to 2795.2 |
| 2       | 3896.8 to 3935.6 | 3945.6 to 3986.8 | 3940.4 to 3962.8 | 3910.8 to 3949.2 |
| 4       | 5226.6 to 5245.6 | 5214.6 to 5230.4 | 5206.4 to 5237.6 | 5191.6 to 5236.0 |

- V5: no error, no flag, `cache.templates_built` empty in each run of the set. Command 6:
  only `memory_bytes` differs (1073741824 and 4294967296), with no hard flag.
- `database_resources` at the last measurement (limit events, file refaults, read, peak):
  A1 6,621, 449,382, 1,841 MB, 1,024 MiB. B1 0, 48,557, 199 MB, 1,029 MiB. B2 0, 6, 0 MB,
  839 MiB. A2 0, 0, 0 MB, 839 MiB.
- A2 at 1 GiB had no limit event. B2 and A2 read 0.0 MB from the disk, and their page cache
  (`file`) was 776 to 784 MiB, against 965 to 983 MiB in A1 and B1. A very possible cause: the
  data files were in the page cache of the host from the runs before. Such a page stays charged
  to the cgroup that read it first. Thus A2 stayed below the limit. No measurement shows this
  cause directly.
- The I/O stall is 4.51 % (A1), 2.77 % (B1), 2.59 % (B2) and 4.18 % (A2). Each run writes
  7.12 GB.
- **Class: I/O-sensitive.** Each measure is equally fit, and the I/O stall is 2 % or more at A
  and at B. The adapter saw no neighbor in the four runs ("alone").

### Cell S

Set 1 (`mem-s-*`): `item` R2 (E1 0.975, E2 1.012, N_A 0.954, N_B 0.990), `confirm` R3 (E1
0.970, E2 1.017, N_A 0.941, N_B 0.988, n 0.059), `tax` R2 (E1 0.975, E2 1.022, N_A 0.976, N_B
1.023). By R4, the set ran again. Set 2 (`mem-s-*r`) is judged alone:

| Measure (µs)               | A1     | B1     | B2     | A2     | E1    | E2    | N_A   | N_B   | n     | Result          |
| -------------------------- | ------ | ------ | ------ | ------ | ----- | ----- | ----- | ----- | ----- | --------------- |
| `item` `none_median_us`    | 2316.8 | 2326.7 | 2434.9 | 2203.5 | 1.004 | 1.105 | 0.951 | 1.047 | 0.049 | R2 equally fit  |
| `confirm` `none_median_us` | 779.2  | 782.6  | 806.2  | 738.0  | 1.004 | 1.092 | 0.947 | 1.030 | 0.053 | R3 not resolved |
| `tax` `without_median_us`  | 2444.7 | 2390.4 | 2646.2 | 2267.0 | 0.978 | 1.167 | 0.927 | 1.107 | 0.107 | R3 not resolved |

The spread is p25 to p75 of the 40 round values in `raw` of each report (µs), by linear
interpolation (the harness rule takes the value at the index floor(f × (n − 1)), and 14 of the
24 values then differ by 12 µs at most):

| Measure   | A1r          | B1r          | B2r          | A2r          |
| --------- | ------------ | ------------ | ------------ | ------------ |
| `item`    | 2264 to 2417 | 2267 to 2418 | 2342 to 2663 | 2176 to 2253 |
| `confirm` | 765 to 803   | 761 to 810   | 783 to 899   | 732 to 756   |
| `tax`     | 2354 to 2540 | 2328 to 2514 | 2509 to 2719 | 2231 to 2361 |

- R5 for `confirm`: |N_B - 1| is 0.012 and 0.030, and |N_A - 1| is 0.059 and 0.053, in sets 1
  and 2. The measure does not repeat at 1 GiB.
- `tax` was R2 in set 1 and R3 (not resolved) in set 2, the judged set. R5 does not apply,
  because set 1 resolved it. The class of S does not depend on `tax`.
- Each control is 0.986 to 1.009 (V4). No design ratio at B is outside its p25 to p75 at A in
  both pairs.
- **Class: memory-sensitive by R5, with neighbors, cause not shown.** The class follows from
  the second part of class 1 (`confirm` does not repeat at 1 GiB).
- Limit of this result: R5 compares the outer runs (A1, A2) with the inner runs (B1, B2). Thus
  it does not separate the memory size from a drift over the set. In both sets A2 was faster
  than A1 (N_A 0.94 to 0.95). In the second set B2 was slower than B1.
- The facts: at 1 GiB, S reads only 0.15 to 0.23 GB, with 2,216 to 2,857 limit events and an
  I/O stall below 1 %. At 4 GiB it has no limit event and reads 0.0 MB.

### Cell L

Both sets are not valid by V4: the `aggregates_batch` control at 4 GiB is 0.978 (B1), 0.978
(B1r) and 0.975 (B2r). B2 of set 1 did not run: the set stopped at B1. At 1 GiB the controls
are 0.983 to 1.012. Thus each measure of L is "not valid in 2 sets".

- **Class: inconclusive.**
- Recorded, not judged (set 2): `build_seconds` 136.2 (A1r), 92.4 (B1r), 94.2 (B2r), 136.4
  (A2r). Set 1: 123.4 (A1), 89.5 (B1). The 5 reads are 0.20 to 0.70 ms with E 0.99 to 1.01. The
  design ratio `e_over_none` at 4 GiB (single 1.99 and 1.93, batch 2.12 and 2.12) is below its
  p25 at 1 GiB in both pairs of set 2.

### Facts of each run

The I/O stall and the memory stall are shares of the runtime (`benchmark_started_at` to
`completedAt`). The values cover the life of the container, with the seed.

| Run                      | Memory | Runtime | Valid                                           | Limit events | File refaults | pgscan     | pgsteal    | Read     | Written  | I/O stall | Memory stall | `memory_peak` | OOM kills | Neighbors                                                          |
| ------------------------ | ------ | ------- | ----------------------------------------------- | ------------ | ------------- | ---------- | ---------- | -------- | -------- | --------- | ------------ | ------------- | --------- | ------------------------------------------------------------------ |
| `mem-c-a1-2026-12-22`    | 1 GiB  | 60 s    | yes                                             | 6,640        | 449,382       | 425,900    | 425,899    | 1.84 GB  | 7.12 GB  | 4.51 %    | 0.05 %       | 1024 MiB      | 0         | alone                                                              |
| `mem-c-a2-2026-12-22`    | 1 GiB  | 59 s    | yes                                             | 0            | 0             | 0          | 0          | 0.00 GB  | 7.12 GB  | 4.18 %    | 0.0 %        | 840 MiB       | 0         | alone                                                              |
| `mem-c-b1-2026-12-22`    | 4 GiB  | 58 s    | yes                                             | 0            | 48,557        | 0          | 0          | 0.20 GB  | 7.12 GB  | 2.77 %    | 0.0 %        | 1031 MiB      | 0         | alone                                                              |
| `mem-c-b2-2026-12-22`    | 4 GiB  | 58 s    | yes                                             | 0            | 6             | 0          | 0          | 0.00 GB  | 7.12 GB  | 2.59 %    | 0.0 %        | 841 MiB       | 0         | alone                                                              |
| `mem-c-pilot-2026-12-22` | 1 GiB  | 86 s    | pilot, not measured (it built the seed in 18 s) | 41,608       | 1,777,999     | 2,944,654  | 2,943,533  | 7.28 GB  | 11.71 GB | 9.35 %    | 0.34 %       | 1024 MiB      | 0         | alone                                                              |
| `mem-l-a1-2026-12-22`    | 1 GiB  | 424 s   | yes                                             | 186,369      | 7,417,845     | 11,337,319 | 10,617,514 | 30.38 GB | 32.43 GB | 15.5 %    | 0.54 %       | 1024 MiB      | 0         | with neighbors (5,13; 5,13 by start event)                         |
| `mem-l-a1r-2026-12-22`   | 1 GiB  | 435 s   | yes                                             | 186,371      | 7,418,744     | 11,141,349 | 10,615,178 | 30.39 GB | 32.25 GB | 17.31 %   | 0.54 %       | 1024 MiB      | 0         | with neighbors (5,13; 5,13 by start event)                         |
| `mem-l-a2r-2026-12-22`   | 1 GiB  | 474 s   | yes                                             | 190,010      | 7,448,419     | 11,113,262 | 10,892,553 | 30.51 GB | 32.34 GB | 24.38 %   | 0.5 %        | 1024 MiB      | 0         | with neighbors (5,13)                                              |
| `mem-l-b1-2026-12-22`    | 4 GiB  | 380 s   | no: V4, batch control 0.9778                    | 10,755       | 1,652,760     | 2,731,517  | 2,652,613  | 6.77 GB  | 27.02 GB | 10.28 %   | 0.16 %       | 4096 MiB      | 0         | with neighbors (5,13)                                              |
| `mem-l-b1r-2026-12-22`   | 4 GiB  | 392 s   | no: V4, batch control 0.9777                    | 13,786       | 2,709,145     | 3,661,372  | 3,622,554  | 11.10 GB | 26.75 GB | 13.71 %   | 0.17 %       | 4096 MiB      | 0         | with neighbors (5,13)                                              |
| `mem-l-b2r-2026-12-22`   | 4 GiB  | 385 s   | no: V4, batch control 0.9749                    | 10,230       | 1,570,142     | 2,594,189  | 2,594,061  | 6.43 GB  | 26.90 GB | 11.89 %   | 0.17 %       | 4096 MiB      | 0         | with neighbors (5,13)                                              |
| `mem-s-a1-2026-12-22`    | 1 GiB  | 575 s   | yes                                             | 2,216        | 36,992        | 376,361    | 373,279    | 0.15 GB  | 3.89 GB  | 0.91 %    | 0.01 %       | 1024 MiB      | 0         | with neighbors (4,12; 5,13; 5,13 by start event)                   |
| `mem-s-a1r-2026-12-22`   | 1 GiB  | 570 s   | yes                                             | 2,324        | 35,923        | 379,903    | 374,759    | 0.15 GB  | 3.96 GB  | 0.89 %    | 0.01 %       | 1024 MiB      | 0         | with neighbors (5,13)                                              |
| `mem-s-a2-2026-12-22`    | 1 GiB  | 566 s   | yes                                             | 2,857        | 55,376        | 401,440    | 397,934    | 0.23 GB  | 3.92 GB  | 0.49 %    | 0.01 %       | 1024 MiB      | 0         | with neighbors (5,13; 5,13 by start event)                         |
| `mem-s-a2r-2026-12-22`   | 1 GiB  | 552 s   | yes                                             | 2,825        | 44,374        | 386,275    | 383,359    | 0.18 GB  | 3.91 GB  | 0.95 %    | 0.01 %       | 1024 MiB      | 0         | with neighbors (4,12; 5,13; 6,14; start event only)                |
| `mem-s-b1-2026-12-22`    | 4 GiB  | 572 s   | yes                                             | 0            | 0             | 0          | 0          | 0.00 GB  | 3.95 GB  | 0.83 %    | 0.0 %        | 2007 MiB      | 0         | with neighbors (4,12; 5,13)                                        |
| `mem-s-b1r-2026-12-22`   | 4 GiB  | 571 s   | yes                                             | 0            | 0             | 0          | 0          | 0.00 GB  | 3.96 GB  | 0.63 %    | 0.0 %        | 2015 MiB      | 0         | with neighbors (5,13)                                              |
| `mem-s-b2-2026-12-22`    | 4 GiB  | 566 s   | yes                                             | 0            | 0             | 0          | 0          | 0.00 GB  | 3.83 GB  | 0.33 %    | 0.0 %        | 2010 MiB      | 0         | with neighbors (5,13; 5,13 by start event)                         |
| `mem-s-b2r-2026-12-22`   | 4 GiB  | 602 s   | yes                                             | 0            | 0             | 0          | 0          | 0.00 GB  | 3.92 GB  | 0.84 %    | 0.0 %        | 2008 MiB      | 0         | with neighbors (4,12; 4,12 by start event; 5,13; start event only) |

### Neighbor facts of each run

The busy shares are from the `cpu<n>` lines of `host_before` and `host_after` of the receipt.
The frequency is of `7,15` at the two snapshots. "Package throttles" is the change of
`package_throttle_count`. The host I/O stall is the change of `/proc/pressure/io` (some) over
the span of the snapshots. "Disk less database" is the change of the `nvme0n1` line less the
bytes of the database. The runner CPU stall is the change of `cpu.pressure` (some) of the
runner. "by start event" is a neighbor seen only by its start event, which records no CPU
list. Its list is from a host snapshot: `5,13` for `frosty_boyd`, `happy_leakey`,
`focused_aryabhata`, `jolly_lichterman` and `upbeat_joliot`, and `4,12` for
`nostalgic_jackson`. "start event only" is such a neighbor that no snapshot shows.

| Run                      | Neighbors seen                                                     | Busy 4,12 | Busy 5,13 | Busy 6,14 | Busy 0-3,8-11 | Frequency 7,15 (MHz) | Package throttles | Host I/O stall | Disk less database             | MemAvailable (GiB) | Runner CPU stall |
| ------------------------ | ------------------------------------------------------------------ | --------- | --------- | --------- | ------------- | -------------------- | ----------------- | -------------- | ------------------------------ | ------------------ | ---------------- |
| `mem-c-a1-2026-12-22`    | alone                                                              | 0.1 %     | 0.0 %     | 0.0 %     | 31.0 %        | 800/800 to 800/800   | 0                 | 1.5 %          | read 0.0 GB, written 0.3 GB    | 54.8 to 54.9       | 0.2 s            |
| `mem-c-a2-2026-12-22`    | alone                                                              | 0.1 %     | 0.0 %     | 0.0 %     | 31.0 %        | 800/800 to 800/800   | 2                 | 1.0 %          | read 0.0 GB, written 0.3 GB    | 54.8 to 54.8       | 0.2 s            |
| `mem-c-b1-2026-12-22`    | alone                                                              | 0.1 %     | 0.0 %     | 0.0 %     | 30.9 %        | 800/800 to 800/800   | 0                 | 0.7 %          | read 0.0 GB, written 0.3 GB    | 54.8 to 54.8       | 0.2 s            |
| `mem-c-b2-2026-12-22`    | alone                                                              | 0.0 %     | 0.0 %     | 0.0 %     | 30.6 %        | 800/800 to 800/800   | 0                 | 0.9 %          | read 0.0 GB, written 0.2 GB    | 54.8 to 54.8       | 0.2 s            |
| `mem-c-pilot-2026-12-22` | alone                                                              | 0.1 %     | 0.0 %     | 0.0 %     | 28.0 %        | 800/800 to 800/800   | 0                 | 2.8 %          | read 0.0 GB, written 0.4 GB    | 54.9 to 54.8       | 0.1 s            |
| `mem-l-a1-2026-12-22`    | with neighbors (5,13; 5,13 by start event)                         | 0.1 %     | 44.1 %    | 0.1 %     | 26.5 %        | 800/800 to 800/800   | 2477              | 8.6 %          | read 11.6 GB, written 16.2 GB  | 54.1 to 54.2       | 0.0 s            |
| `mem-l-a1r-2026-12-22`   | with neighbors (5,13; 5,13 by start event)                         | 0.1 %     | 37.7 %    | 0.1 %     | 25.5 %        | 800/800 to 800/800   | 1703              | 11.4 %         | read 34.0 GB, written 29.2 GB  | 54.8 to 54.1       | 0.0 s            |
| `mem-l-a2r-2026-12-22`   | with neighbors (5,13)                                              | 0.2 %     | 37.0 %    | 0.2 %     | 24.9 %        | 800/800 to 800/800   | 2116              | 15.6 %         | read 81.1 GB, written 76.9 GB  | 54.2 to 54.1       | 0.0 s            |
| `mem-l-b1-2026-12-22`    | with neighbors (5,13)                                              | 0.2 %     | 28.7 %    | 0.1 %     | 23.8 %        | 800/800 to 800/800   | 916               | 10.5 %         | read 29.8 GB, written 52.3 GB  | 54.2 to 54.9       | 0.0 s            |
| `mem-l-b1r-2026-12-22`   | with neighbors (5,13)                                              | 0.2 %     | 33.4 %    | 0.2 %     | 24.7 %        | 800/800 to 800/800   | 2731              | 13.1 %         | read 47.7 GB, written 68.2 GB  | 54.1 to 54.2       | 0.0 s            |
| `mem-l-b2r-2026-12-22`   | with neighbors (5,13)                                              | 0.1 %     | 36.8 %    | 0.2 %     | 25.7 %        | 800/800 to 800/4606  | 2263              | 12.1 %         | read 50.7 GB, written 62.9 GB  | 53.5 to 54.3       | 0.0 s            |
| `mem-s-a1-2026-12-22`    | with neighbors (4,12; 5,13; 5,13 by start event)                   | 26.7 %    | 36.6 %    | 0.1 %     | 27.5 %        | 800/800 to 800/800   | 1331              | 23.8 %         | read 181.9 GB, written 35.4 GB | 53.6 to 53.6       | 0.0 s            |
| `mem-s-a1r-2026-12-22`   | with neighbors (5,13)                                              | 0.1 %     | 49.4 %    | 0.0 %     | 27.8 %        | 800/800 to 800/800   | 588               | 3.5 %          | read 15.3 GB, written 26.5 GB  | 54.1 to 54.1       | 0.0 s            |
| `mem-s-a2-2026-12-22`    | with neighbors (5,13; 5,13 by start event)                         | 0.1 %     | 49.9 %    | 0.0 %     | 28.1 %        | 800/800 to 800/800   | 1956              | 3.7 %          | read 32.0 GB, written 36.4 GB  | 54.2 to 54.2       | 0.0 s            |
| `mem-s-a2r-2026-12-22`   | with neighbors (4,12; 5,13; 6,14; start event only)                | 14.5 %    | 7.8 %     | 2.8 %     | 25.2 %        | 800/800 to 800/800   | 111               | 1.1 %          | read 0.2 GB, written 5.6 GB    | 53.2 to 54.7       | 0.0 s            |
| `mem-s-b1-2026-12-22`    | with neighbors (4,12; 5,13)                                        | 8.0 %     | 49.8 %    | 0.1 %     | 27.8 %        | 800/800 to 800/800   | 1426              | 11.0 %         | read 94.9 GB, written 46.5 GB  | 53.5 to 54.3       | 0.0 s            |
| `mem-s-b1r-2026-12-22`   | with neighbors (5,13)                                              | 0.1 %     | 51.3 %    | 0.0 %     | 29.5 %        | 800/800 to 800/800   | 1025              | 3.1 %          | read 31.0 GB, written 34.7 GB  | 54.1 to 54.1       | 0.0 s            |
| `mem-s-b2-2026-12-22`    | with neighbors (5,13; 5,13 by start event)                         | 0.1 %     | 46.8 %    | 0.0 %     | 27.9 %        | 800/800 to 800/800   | 1614              | 4.3 %          | read 37.8 GB, written 38.6 GB  | 54.3 to 54.3       | 0.0 s            |
| `mem-s-b2r-2026-12-22`   | with neighbors (4,12; 4,12 by start event; 5,13; start event only) | 25.7 %    | 52.2 %    | 15.3 %    | 31.3 %        | 800/4606 to 800/800  | 640               | 2.8 %          | read 34.5 GB, written 42.2 GB  | 54.1 to 53.3       | 0.0 s            |

- The C runs had no neighbor seen. Each S and L run had a `bench` run on `5,13`, and some had
  a micro run on `4,12`.
- The package throttle count rose by 111 to 2,731 in each run with neighbors, and by 0 to 2 in
  each run alone.

### Decision

- **C is I/O-sensitive: the capacity reference keeps 1 GiB,** the smallest sufficient size
  (RFC 0064). C had no neighbor, so the result has no label "with neighbors".
- Limit: no cell of 10,000,000 rows was measured in a capacity run. At 1 GiB, the C read with
  1,000,000 rows reached the limit only in A1, and A2 at 1 GiB had no limit event.
- `MEMORY` of `make bench-micro` stays 1. No design ratio of S is outside its range at A. The
  rule does not apply to L, because its sets are not valid.
- The L values, not judged: `e_over_none` of the single append is 2.40 to 3.00 at 1 GiB and
  1.93 to 2.03 at 4 GiB, in both sets. `build_seconds` gives E 0.679 and 0.691 in set 2. A step
  that builds more data than the memory size, as `aggregates` with 10,000,000 events (5.3 GB),
  is the class to measure again. The first fault to find is its batch control at 4 GiB. Item
  `memory-calibration-follow-up` holds this work.

### Runtime and observed use

- Process time: 144 minutes of runs, from 18:05 to 20:29, in two cycles: cycle 1 (104
  minutes: set S, set L, the pilot of C, set C, set L again) and cycle 2 (40 minutes: set S
  again). The estimate was about 2.0 hours.
- Runs: 19 adapter runs (14 micro runs, 4 capacity runs, the pilot of C), and one smoke run.
  Each run of S took 552 to 602 s, of L 380 to 474 s, and of C 58 to 60 s.
- AI work: about 350k tokens (estimate of the session).

| Resource | Configured limit                | Observed use                                                                    |
| -------- | ------------------------------- | ------------------------------------------------------------------------------- |
| CPU      | `7,15`, no quota, runner 2 CPUs | 2 logical CPUs, the runner CPU stall 0.0 to 0.2 s for each run                  |
| RAM      | 1 GiB and 4 GiB, runner 2 GiB   | `memory_peak` 4,096 MiB (L at 4 GiB), 2,010 MiB (S at 4 GiB)                    |
| Storage  | none                            | `/var/lib/docker` free 498 to 530 GiB (receipts), MemAvailable 53.2 to 54.9 GiB |
| Time     | 30 minutes each run             | 602 s at most                                                                   |
| I/O      | none                            | L at 1 GiB: 30.5 GB read and 32.4 GB written at most                            |
