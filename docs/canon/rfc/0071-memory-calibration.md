# RFC 0071: Memory calibration

2026-12-22 to 2026-12-27 · Claude Code · Outcome: the capacity reference keeps 1 GiB (C is
I/O-sensitive, and also the cell of 10,000,000 rows). L is memory-sensitive in its build and not in
its reads, so a decision from a large build uses 4 GiB. S is memory-sensitive by R5, but two causes
that are not the memory size explain it, and its second look has no valid set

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

## Follow-up (2026-12-26): causes, changes and rules, before any run

Backlog item `memory-calibration-follow-up`, closed 2026-12-27. The rules are from before the first
run of the new sets, and the results are at the end. No limit changed: the control range, r, n and
R1 to R5 are as above.

### Why the batch control of L fails

The table gives each recorded run of `aggregates`. "Interval" is the 95 % interval of the median
from the ranks of the 40 round ratios (`medianInterval`). `micro-full` is the pilot, a run alone.

| Run                                 | Memory | Batch control | Interval       | Single control | Interval       |
| ----------------------------------- | ------ | ------------- | -------------- | -------------- | -------------- |
| `micro-full-aggregates-2026-12-22a` | 1 GiB  | 1.001         | 0.971 to 1.027 | 1.004          | 0.992 to 1.032 |
| `mem-l-a1`                          | 1 GiB  | 0.983         | 0.944 to 1.012 | 1.009          | 0.997 to 1.026 |
| `mem-l-a1r`                         | 1 GiB  | 1.003         | 0.964 to 1.033 | 1.012          | 1.006 to 1.040 |
| `mem-l-a2r`                         | 1 GiB  | 1.007         | 0.977 to 1.047 | 0.999          | 0.982 to 1.020 |
| `mem-l-b1`                          | 4 GiB  | 0.978         | 0.955 to 1.018 | 1.018          | 1.003 to 1.024 |
| `mem-l-b1r`                         | 4 GiB  | 0.978         | 0.943 to 1.049 | 1.020          | 0.989 to 1.039 |
| `mem-l-b2r`                         | 4 GiB  | 0.975         | 0.948 to 1.023 | 1.002          | 0.983 to 1.026 |

| Possible cause                                      | Evidence                                                                                                                                                                                                                                   | Verdict                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Too few and too short rounds                        | A batch round of `none` takes 0.33 s. Each batch interval contains 1, and each is 0.056 to 0.106 wide. The allowed range is 0.04 wide. So the step cannot judge a control of 2 %, at 1 GiB or 4 GiB.                                       | proved                                        |
| Order of the designs                                | The designs ran in a cycle, so the control always ran directly after `none`, and a batch round of `none` always after `e`. The single control is 1.3 % slow over 4 runs at 1 GiB, and 1.1 % at 4 GiB (ratio of the medians, p below 0.02). | a small real difference; the order is likely  |
| Memory size                                         | The two designs work on a table of about 12 MB, which fits in `shared_buffers`. The three batch controls at 4 GiB are low, but a swap test of the pairs gives p = 0.06 to 0.29.                                                            | not proved                                    |
| Dead versions and snapshots (RFC 0070, first cause) | `none` and its control only insert into an empty table. Each round reads the same number of blocks (below).                                                                                                                                | not the cause                                 |
| Place in an index (RFC 0070, second cause)          | Each design has its own table with the same roots, so no design has a better place. The blocks are equal (below).                                                                                                                          | not the cause                                 |
| Autovacuum                                          | It was off on the tables of the step.                                                                                                                                                                                                      | not the cause                                 |
| Jobs of pg_cron                                     | They ran in the rounds. They do not change the blocks, but they use CPU time at random times.                                                                                                                                              | a part of the noise is possible; not measured |
| Drift                                               | The two halves of the rounds do not agree on a direction (B1 0.967 and 0.983, B1r 1.002 and 0.976, B2r 0.973 and 0.986).                                                                                                                   | not proved                                    |

- **Work of the two designs,** from a diagnostic copy of the step on the workstation (2 CPUs, 2
  GiB, 40 rounds). These numbers do not depend on the load. In each round, and in each of the two
  kinds, `none` and its control read exactly 92,073 blocks for 30,000 appends. The WAL of a round
  is 13.64 MB (single) and 12.45 MB (batch) for both. So the work is equal, and a control that is
  out of its range is a difference of time only.
- **The rule for the median** adds a part. With 40 rounds, the harness takes the lower of the two
  middle values. For B1r, the mean of the two gives 0.987, which is in the range.
- **What is not proved:** that chance alone gives three low controls at 4 GiB. If the designs
  were equal, a resample of the rounds of these runs gives a control out of the range in 12 % of
  the runs at 4 GiB, 9 % at 1 GiB with neighbors, and 1 % alone. A small effect of the order can
  add to that. The next run separates them.

### The change of `aggregates`

1. The designs run in a balanced order, and not in a cycle.
2. The appends have 84 measured rounds, not 40: 14 times each of the 6 orders. With the noise of
   the recorded runs, equal designs are then out of the range in 0.1 % of the runs alone, and in 3 %
   with neighbors at 4 GiB.
3. The jobs of pg_cron are paused during the step.
4. The report has `blocks_per_operation` and `wal_bytes_per_operation` of each design, and
   `control_over_none_interval`. The report does not judge them. V7 below does.

**Check on the workstation** (12 measured rounds, the reads at 1,000,000 events only): no error, and
`none` and its control have the same work: 3.0691 blocks for each append in each round, and a WAL
ratio of 1.00 (454.8 bytes single, 415.1 batch).

The control range stays 0.98 to 1.02. The projection now ends with 6,340,000 rows, not 3,700,000,
so `e_over_none` does not compare with an earlier run. The build and the reads do not change.

### Cell S: two causes, and none of them is the memory size

- **The neighbors, very possible.** Over the 8 runs of the two sets, `none_median_us` of the item
  follows the sum of the busy shares of the other three pairs (correlation 0.95; `confirm` 0.87,
  `tax` 0.94). In set 2, A2 is the fastest run and had the least neighbor load (25 %), and B2 is
  the slowest and had the most (93 %). The run alone at 1 GiB (`micro-full-attempt-checkpoint`,
  2026-12-22) is faster than all 8. The load and the place in the set moved together, so this is
  no proof.
- **The table state, proved.** On the workstation (16 measured rounds), one item of `none` reads
  179 to 547 blocks of `consumer_queues`. The number increases from round to round, and falls
  after each autovacuum. This is the same kind of cause as the first one of RFC 0070. The rounds
  on sds-01 show the same form: the time of the 4 designs together increases by 5 to 10 % over 7
  to 15 rounds, and then falls, also in the run alone. The controls stay valid, because a balanced
  order gives each design the same part. But the median of a run depends on the times of
  autovacuum, and S compares the medians of runs. With the jobs paused and no vacuum, the number
  only increases: 375 to 1,881 blocks. So the dead entries are the cause, and a pause of the jobs
  alone is no fix.
- **So R5 for `confirm` is no evidence for the memory size.** The class "memory-sensitive by R5" of
  S stays as a record of its rules. Do not use it for a decision.

**The change of `attempt-checkpoint`:** the jobs are paused, autovacuum is off on `log` and
`consumer_queues`, and each round starts with a `VACUUM` of `consumer_queues`. The report has the
blocks of the queue that one item reads (`attempt_checkpoint_queue_blocks` and
`attempt_checkpoint_tax_queue_blocks`), for V7 below. The times do not compare with an earlier run.

**Check on the workstation,** 12 measured rounds, blocks of the queue that one item of `none` reads:

| Step                                                   | Smallest round | Largest round | Largest over smallest |
| ------------------------------------------------------ | -------------- | ------------- | --------------------- |
| As it was, item part (16 rounds)                       | 179            | 526           | 2.9                   |
| As it was, tax part (16 rounds)                        | 319            | 547           | 1.7                   |
| The jobs paused, no vacuum, item part (16 rounds)      | 375            | 1,103         | 2.9                   |
| The jobs paused, no vacuum, tax part (16 rounds)       | 1,319          | 1,881         | 1.4                   |
| The jobs paused, a vacuum before each round, item part | 311            | 330           | 1.06                  |
| The same, tax part (`without`)                         | 294            | 304           | 1.03                  |

With the change, the control over the reference is 0.995 (item part) and 1.004 (tax part).

### Rules of the new sets

The rules above apply, with V2 and V3 of the revision of 2026-12-22. "The commit of these rules"
is the commit of the run, which must contain this section. All runs of a set have the same commit.
These rules are new:

- **V6, alone.** Each run has `isolation.label` = `alone` in its receipt. A run with a neighbor is
  not valid. Start no other QA run on sds-01 during a set.
- **V7, equal work** (L and S). In the report, `control_over_none_median` of each block and WAL
  fact is 0.99 to 1.01 (`control_over_without_median` for the tax). For S, the largest round of
  `none` and of `without` reads at most 1.15 times the blocks of the smallest (1.06 on the
  workstation, and 2.9 before the change).
- **Stop rule.** A run that is not valid ends its set. A cell has at most two sets: the second one
  only by R4. Do not run a third set, and do not replace a run. With a V7 failure, do not start the
  second set before the cause is found and written here.
- **Order.** Pilot of H, set H, set L, set S. H can change the reference, so it is first. Each set
  is judged alone, so a stop after a set keeps its result.

#### Cell H: 10,000,000 rows

- **Run:** `make bench PROFILE=capacity ONLY=publish-history-10000000`. The history of the queue
  has 10,000,000 rows, and the copied database has 6.8 GB. It is the cell for which the queue
  indexes no longer fit in the memory (`qa/capacity-core.js`). The read cells of this size are not
  a part of H: a list read uses few blocks, and C was equally fit.
- **Judged measures:** `committed_events_per_second` at 1, 2 and 4 writers. The workload has one
  repetition, so each value is one window of 5 s, not a median of 3.
- **Can one window be sufficient?** In the 5 pairs of full runs (`main-pilot-*` and `main-*`,
  2026-12-23 to 2026-12-26, the same commit in each pair), the ratios are 0.985 to 1.088. So r =
  0.10 holds, with a small margin. The pilot runs built their seeds; the runs of set H do not.
- **Order:** the pilot (not measured, it builds the seed), then A1, B1, B2, A2.
- **Limit:** at 4 GiB the data does not fit in the memory either. H compares 1 GiB with 4 GiB, not a
  limit with no limit.
- The copy of the template is new in each measurement, and is larger than each limit. So the effect
  of A2 in set C (pages in the cache of the host from an earlier run) can only be small for the
  measured data.

| Class of H                      | Decision                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| memory-sensitive                | The capacity reference uses 4 GiB from the next full run of main, because it is one run with one memory size. Correct M6, M8 and M20 of RFC 0061. |
| I/O-sensitive, or not sensitive | The reference keeps 1 GiB. Remove the limit "no cell of 10,000,000 rows".                                                                         |
| inconclusive                    | The reference keeps 1 GiB, and the limit stays with the reason.                                                                                   |

#### Set L

- **Run:** `make bench-micro STEP=aggregates`, in the order A1, B1, B2, A2. The judged measures are
  those of cell L.

| Batch or single control  | Its interval                       | Meaning                                                                                                                                         |
| ------------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.98 to 1.02 in each run | any                                | V4 passes. Judge the set.                                                                                                                       |
| Out of the range         | contains a value from 0.98 to 1.02 | The rounds still do not resolve 2 %. The set is not valid. R4 permits the second set.                                                           |
| Out of the range         | is fully outside of the range      | Two designs with equal work have different times. This method cannot give a valid control. Stop, with no second set. Record this as the reason. |

- **Two sets that are not valid** end the cell: L cannot be valid with this method. The reason is
  then the table above.
- **The result decides** only the class of the steps that build more data than the memory limit
  (`aggregates` and `roots`). Memory-sensitive: such a step uses `MEMORY=4` for a decision from
  its build time or from the ratio of a design with a large projection, and SOP 0006 says so.
  Otherwise it keeps 1 GiB. `MEMORY` of `make bench-micro` stays 1 in each case.

#### Set S, in the order B, A, A, B

- **Run:** `make bench-micro STEP=attempt-checkpoint`, in the order B1, A1, A2, B2. The names keep
  the definitions: E1 = B1/A1, E2 = B2/A2, N_A = A2/A1, N_B = B2/B1. Now A is inside and B is
  outside.
- **R5 does not apply.** It uses the place in the set. For each judged measure, the first row that
  applies:

| Result                                         | Meaning                                                                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| R1, an effect with B faster                    | memory-sensitive, with fewer refaults and read bytes in both pairs (class 1)                             |
| R1, an effect with B slower                    | inconclusive (class 2)                                                                                   |
| R2, equally fit                                | The difference of the first sets does not come back. The memory size is not its cause.                   |
| R3, and only N_A differs from 1 by more than r | The place is different and the memory size is the same as before: 1 GiB does not repeat. Run set 2 (R4). |
| R3, and only N_B differs from 1 by more than r | The outer runs do not repeat at each memory size: a drift, not the memory size. Run set 2 (R4).          |
| R3, and both differ                            | The method does not repeat. Run set 2 (R4).                                                              |

- **After set 2:** the same row of the two N_A or N_B rows in both sets gives that meaning. Each
  other result is "not valid in 2 sets".
- **The result decides** if the class of S stays. `MEMORY` of `make bench-micro` stays 1, except
  when a design ratio at B is outside its p25 to p75 at A in both pairs ("Decision rule").
- **Is it worth its runtime?** It has the lowest value of the three: no open decision uses S, and
  the two causes above already explain the first result. It costs about 45 minutes. If the time is
  short, leave it out, and record that.

### Commands of the follow-up

Run them from a clean worktree at the commit, with the CPUs reserved (SOP 0019, step 2). `<m>` is
`--cpuset 7,15 --cgroup-parent bench.slice --max-load 8 --timeout 30 --deadline 45`, and `<b>` is
`<m> --runner-cpuset 6,14` (SOP 0019, "Runs at the same time", rule 9). `<d>` is the date of the
run. The `make` line is the definition of the run, and the adapter line is the same run.

```sh
# H: the pilot, then A1, B1, B2, A2
make bench PROFILE=capacity ONLY=publish-history-10000000 \
  CPUSET=7,15 CGROUP_PARENT=bench.slice MEMORY=1
node .agents/qa/swarm.js bench mem-h-pilot-<d> --profile capacity \
  --only publish-history-10000000 --memory 1 <b>
node .agents/qa/swarm.js bench mem-h-a1-<d> --profile capacity \
  --only publish-history-10000000 --memory 1 <b>
node .agents/qa/swarm.js bench mem-h-b1-<d> --profile capacity \
  --only publish-history-10000000 --memory 4 <b>
node .agents/qa/swarm.js bench mem-h-b2-<d> --profile capacity \
  --only publish-history-10000000 --memory 4 <b>
node .agents/qa/swarm.js bench mem-h-a2-<d> --profile capacity \
  --only publish-history-10000000 --memory 1 <b>

# L: A1, B1, B2, A2
make bench-micro STEP=aggregates CPUSET=7,15 CGROUP_PARENT=bench.slice MEMORY=1
node .agents/qa/swarm.js micro aggregates mem-l2-a1-<d> --memory 1 <m>
node .agents/qa/swarm.js micro aggregates mem-l2-b1-<d> --memory 4 <m>
node .agents/qa/swarm.js micro aggregates mem-l2-b2-<d> --memory 4 <m>
node .agents/qa/swarm.js micro aggregates mem-l2-a2-<d> --memory 1 <m>

# S: B1, A1, A2, B2
make bench-micro STEP=attempt-checkpoint CPUSET=7,15 CGROUP_PARENT=bench.slice MEMORY=4
node .agents/qa/swarm.js micro attempt-checkpoint mem-s2-b1-<d> --memory 4 <m>
node .agents/qa/swarm.js micro attempt-checkpoint mem-s2-a1-<d> --memory 1 <m>
node .agents/qa/swarm.js micro attempt-checkpoint mem-s2-a2-<d> --memory 1 <m>
node .agents/qa/swarm.js micro attempt-checkpoint mem-s2-b2-<d> --memory 4 <m>
```

A set that runs again has `r` at the end of each name.

| Runs        | Estimate, with 1 minute of the adapter for each run | Source                                                                       |
| ----------- | --------------------------------------------------- | ---------------------------------------------------------------------------- |
| Pilot of H  | 7 minutes                                           | The seed took 227 to 232 s in the pilots of 2026-12-23 to 2026-12-26         |
| Set H       | 10 minutes                                          | The same cell with one small cell took 2.2 to 2.5 minutes on 2026-12-22      |
| Set L       | 52 minutes                                          | 380 to 474 s before, and 44 more rounds of about 6 s: 11 to 13 minutes a run |
| Set S       | 45 minutes                                          | 552 to 602 s before, and a vacuum in each round                              |
| Second sets | up to 107 minutes                                   | Only by R4                                                                   |

### Result of set H (2026-12-26): I/O-sensitive, the reference keeps 1 GiB

Commit `62a745b`, receipts `0b634214`, `391d6886`, `35915b60` and `d6b6cdf0`, each `alone`, with no
environment problem, no flag and no built template. The rates are committed events each second.

| Writers | A1    | B1    | B2    | A2    | E1    | E2    | N_A   | N_B   | Result          |
| ------- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | --------------- |
| 1       | 412.8 | 410.2 | 408.8 | 410.4 | 0.994 | 0.996 | 0.994 | 0.997 | equally fit, R2 |
| 2       | 356.2 | 350.8 | 350.4 | 351.6 | 0.985 | 0.997 | 0.987 | 0.999 | equally fit, R2 |
| 4       | 479.6 | 475.4 | 478.8 | 480.8 | 0.991 | 0.996 | 1.003 | 1.007 | equally fit, R2 |

| Run | Memory | File refaults | Read    | Written | I/O stall | Memory stall | OOM kills |
| --- | ------ | ------------- | ------- | ------- | --------- | ------------ | --------- |
| A1  | 1 GiB  | 6,587,634     | 32.1 GB | 20.5 GB | 32.7 %    | 2.3 %        | 0         |
| B1  | 4 GiB  | 6,171,800     | 25.8 GB | 20.5 GB | 29.2 %    | 1.3 %        | 0         |
| B2  | 4 GiB  | 5,627,625     | 23.1 GB | 20.5 GB | 28.0 %    | 1.0 %        | 0         |
| A2  | 1 GiB  | 6,718,401     | 27.5 GB | 20.5 GB | 32.8 %    | 2.3 %        | 0         |

- **Class: I/O-sensitive.** Each measure is equally fit, and the I/O stall is above 2 % in each run.
  The stall is of the whole run, with each copy of the template, not of the windows alone.
- **Decision:** the capacity reference keeps 1 GiB. The limit "no cell of 10,000,000 rows was
  measured in a capacity run" is removed for a publication with that history. The list reads of
  this size are not measured.

### Result of set S (2026-12-26): not valid, and stopped

Run B1 (`mem-s2-b1-2026-12-26`, receipt `c0870208`) is not valid by V7, so the set ended.

- **V4 passes:** 0.998 (item), 1.000 (confirm) and 1.000 (tax).
- **V7 fails:** in the tax part, one of the 40 rounds of `without` read 147 blocks of the queue for
  each item, and the other 39 read 294 to 323. The largest over the smallest is 2.19 (limit 1.15).
  The item part has 1.06. The time of that round is 2 % below the median.
- **Cause: not known.** It is possible that the vacuum before the round removed pages of an index,
  so the searches read fewer blocks until the index grew again. No record shows it.
- **Decision: no second set.** V7 needs the cause first, and the limit does not change after a run.
  The set has the lowest value of the three ("Is it worth its runtime?"): no open decision uses S. The
  class "memory-sensitive by R5" stays a record, and is no evidence for a memory size.

### Result of set L (2026-12-27): memory-sensitive, only in the build

Commit `3cd498a`, receipts `aabc510e`, `6780709d`, `f2ad23be` and `8efd5c36`. Each run is `alone` and
valid: the single control is 1.006 to 1.012, the batch control 0.992 to 1.010, and the blocks and the
WAL of the control are equal. A run before it (`mem-l2-a1-2026-12-26`, receipt `4b13d780`) stopped at
the check of the lineage reads and measured nothing, because RFC 0074 changed them. The step was
corrected in `3cd498a`, and the set started again from A1.

| Measure            | A1       | B1       | B2       | A2       | E1    | E2    | N_A   | N_B   | Result                  |
| ------------------ | -------- | -------- | -------- | -------- | ----- | ----- | ----- | ----- | ----------------------- |
| `build_seconds`    | 95.0     | 70.2     | 68.8     | 96.4     | 0.739 | 0.714 | 1.014 | 0.980 | an effect, B faster, R1 |
| `roots_first`      | 0.775 ms | 0.772 ms | 0.775 ms | 0.776 ms | 0.996 | 0.999 | 1.001 | 1.004 | equally fit, R2         |
| `roots_page_100`   | 0.806 ms | 0.803 ms | 0.802 ms | 0.804 ms | 0.996 | 0.998 | 0.998 | 0.999 | equally fit, R2         |
| `timeline_short`   | 0.191 ms | 0.191 ms | 0.191 ms | 0.191 ms | 1.000 | 1.000 | 1.000 | 1.000 | equally fit, R2         |
| `timeline_typical` | 0.260 ms | 0.261 ms | 0.260 ms | 0.262 ms | 1.004 | 0.992 | 1.008 | 0.996 | equally fit, R2         |
| `timeline_long`    | 0.287 ms | 0.288 ms | 0.287 ms | 0.288 ms | 1.003 | 0.997 | 1.003 | 0.997 | equally fit, R2         |

| Run | Memory | File refaults | Read    | Written | I/O stall | Memory stall | OOM kills |
| --- | ------ | ------------- | ------- | ------- | --------- | ------------ | --------- |
| A1  | 1 GiB  | 7,690,806     | 31.5 GB | 39.0 GB | 9.5 %     | 0.4 %        | 0         |
| B1  | 4 GiB  | 1,626,442     | 6.7 GB  | 33.5 GB | 2.6 %     | 0.1 %        | 0         |
| B2  | 4 GiB  | 1,639,833     | 6.7 GB  | 33.1 GB | 3.9 %     | 0.1 %        | 0         |
| A2  | 1 GiB  | 7,646,309     | 31.3 GB | 39.2 GB | 9.5 %     | 0.3 %        | 0         |

- **Class: memory-sensitive (class 1).** The build is 26 to 29 % faster with 4 GiB, with fewer
  refaults and read bytes in both pairs. The five reads do not change.
- **Not judged, but the same direction:** `e_over_none` of the single append is 2.33 and 2.29 at 1
  GiB, and 1.72 and 1.74 at 4 GiB. So a small memory makes a design with a large projection look
  worse than it is.
- **Decision:** a step that builds more data than the memory limit (`aggregates`, `roots`) uses
  `MEMORY=4` for a decision from its build time, or from the ratio of a design with a large
  projection (SOP 0006). `MEMORY` of `make bench-micro` stays 1.
- The earlier results of these steps at 1 GiB stay as records. Their ratios for a large projection
  can be too high. This item did not judge the decisions that used them again.

### Not verified

- No run of the changed steps on reserved CPUs. The workstation had a load of 9 to 36 on 4 CPUs, so
  its times are not evidence.
- That the balanced order removes the difference of the single control.
- That the dead entries of the queue explain the size of the differences of S on sds-01. Only the
  blocks and the form of the curve are measured.
- The dead entries of the queue in production. There, the work between two vacuums is different.
- The changed step `aggregates` with its 84 rounds and its 10,000,000 events. The local smoke had 12
  rounds and only the reads at 1,000,000 events. The first run of set L is its first full run.
