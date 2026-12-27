# RFC 0053: Sortable dead letter list

2026-12-07 to 2026-12-27 · Developer and Claude Code · Outcome: option A built for the admin
portal (RFC 0051), benchmark done (2026-12-12). Issue #29 (2026-12-21): the history of all
groups comes first; stage 1 is done, and its index is built (2026-12-27); stage 2 is built; open
item 4 and stage 3 wait for one decision of the developer

## Problem

- The admin portal (RFC 0051) shows the dead letters in a table. Each column title is a
  sort button: age, aggregate, root, event and consumer group. Each column sorts in
  ascending or descending order, one column at a time.
- `consumer_queue_read_dead_letters` returns one order only: the oldest dead letter first,
  then the event ID. An index gives this order, and the read turns sorting off
  (RFC 0033).
- The read does not return the root.

## Proposal (option A)

The read gets two new parameters:

| Parameter      | Values                                                | Default       |
| -------------- | ----------------------------------------------------- | ------------- |
| Sort column    | dead lettered, aggregate, root, event, consumer group | dead lettered |
| Sort direction | ascending, descending                                 | ascending     |

- **Default column:** the current index gives both directions. PostgreSQL can scan an
  index backward, so the descending order needs no new index.
- **Other columns:** each column needs its own index, or the read sorts the rows in
  memory.
- **In-memory sort:** this is enough while the open dead letters are few. The read
  comment already states that the open dead letters stay few.
- **Root:** the read gets the root from the log with a join on the event ID. The root
  stays only in the log.

## Option B (rejected)

The portal sorts one page of rows itself. The order is wrong when there are more dead
letters than one page.

## Built (Claude Code, 2026-12-07)

- The parameters are `sort_column` (`dead lettered`, `aggregate`, `root`, `event`,
  `consumer group`) and `descending`. A wrong value raises SQLSTATE 22023.
- The read returns the root and the event, from a join with the log on the event ID.
- **Default column:** the read keeps the shared filter helper and its indexes. For a
  descending order, each key of the order is descending, so PostgreSQL reads the index
  backward.
- **Other columns:** the read turns sorting on for its call only, with `set_config` in the
  routine. The `SET` clause of the routine restores the setting at the end of the call, so
  the session of the caller keeps its setting (ADR C02). The filters are plain equalities.
- **Tie order:** the event ID, in the same direction.

## Open items

1. **Handled dead letters.** Done for the dead-lettered time (2026-12-27): see "Built: the history
   of all groups". For the aggregate and the group, see "Built: the sort by
   aggregate and group".
2. **Benchmark.** Done (2026-12-12).
3. **Parallel workers on the default column.** At 10 million events, the default read starts
   workers and takes 29 ms; without them it takes 1.8 ms. Done (2026-12-27): the dead-lettered time
   has no workers, in the two directions.
4. **Other columns on the open list.** `root` and `event` are above the upper limit when many
   dead letters are open. The developer decides (proposal 3, and the
   recommendation in "Stage 3: root and event").

## Benchmark plan (set 2026-12-11, before the run)

The step `make bench-micro STEP=dead-letter-sort` measures the read of each sort column. It
compares the columns and the options of open item 1 inside one run, on one host. It does not
compare a time with a fixed target.

### Seed

The seed writes to the real log and queue, with one queue row for each event. The triggers are
off during the seed.

| Size | Log events = queue rows | Open dead letters (0.5 %) | Handled dead letters (1 %) |
| ---- | ----------------------- | ------------------------- | -------------------------- |
| 1    | 1,000,000               | 5,000                     | 10,000                     |
| 10   | 10,000,000              | 50,000                    | 100,000                    |

- 10 consumer groups: one has 50 % of the rows, and nine share the rest (about 5.6 % each).
- 20 aggregates: one has 40 % of the rows.
- 5 event names, so the event column has many ties. The roots are almost unique.
- The dead-lettered time is not in the event order.
- Size 10 adds 9,000,000 newer events to size 1.
- The database has 0.5 CPU and 1 GiB, as each micro step.

### Cells and designs

- **Cells:** 2 sizes × 2 lists (open, handled) × 4 filters (none, the large group, a small
  group, the large aggregate) = 16 cells.
- **Designs in each cell:** `dead_lettered` (the reference), `control` (the same call
  again), `dead_lettered_desc`, `aggregate`, `root`, `event` and `consumer_group`. The other
  columns run ascending only, because a sort costs the same in both directions.
- **Call:** the real routine, as the portal calls it, with `row_limit => 1001`.
- **Rows:** each design returns the same rows, in the same order, as a plain query on the
  tables. If not, the run fails.
- **Plan:** one call of each design with `auto_explain`, before the timed rounds: the index,
  the sort method, the rows, the shared hit and read blocks, and the temporary blocks.
- **Rounds:** 2 warm-up rounds. Then 28 rounds in a balanced order, or 14 when one call of a
  design takes more than 500 ms. A round of a design is the median of its calls, and the calls
  of a round of each design take about 500 ms, from its warm-up time. The control has the
  calls of the reference.
- **Change after the smoke (2026-12-11, before run a):** the first smoke set the calls of each
  design from the reference. A slow sort then took up to 200 slow calls in each round, and the
  smoke of size 1 did not end in 125 minutes. Only the number of calls changed. The cells, the
  designs, the validity and the limit did not change.

- **Change after smoke 2 (2026-12-11, before run a):** in smoke 2, 5 of 8 controls were not
  valid, and no round of the reference took 500 ms. A single warm-up call that hit a quota
  pause set the calls of a fast read too low. These changes are made before run a. The rules,
  the cells, the designs, the seed and the options table do not change.
  - **Calls:** the time of a design is the minimum of 3 warm-up calls. A round of each design
    takes about 1000 ms, with at least 3 and at most 2000 calls.
  - **Record:** each round records its real time and the quota pause of the container
    (`throttled_usec`). Each plan records the time of its call and the parallel workers.
  - **Limit:** only valid cells give the limit of a size. If no accepted cell is valid, the
    size has no limit.

### Validity

- A cell is valid when the median ratio of its control to the reference is from 0.98 to
  1.02.
- A cell that is not valid is marked in the results and is not evidence.
- If a cell of size 10 is not valid, run `SIZES=10` again. At most two runs of `SIZES=10`
  after run a.
- The host load (1 minute) at the start and at the end is in the report.
- All runs use the same host.

### Comparison

- **Columns:** each design against the reference in the same cell, round by round. A column
  is "equally fit" when the p25 to p75 of its ratio includes 1.00. Otherwise it is faster or
  slower by its median ratio.
- **Upper limit (provisional):** two times the longest read that the built design accepts. That
  read is the median of the reference (the default column) in the open cells with each filter,
  and in the handled cells with a group filter, at the same size. RFC 0029 accepts these reads:
  the open list stays small, and the group's service reads its own history. The step reports
  the limit for each size (`limits`). A read above it is too slow, and the option that needs
  that read is not fit.

### Options of open item 1

Each option permits a set of reads on the handled list at size 10:

| Option                                    | Reads that it permits on the handled list                                   |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| Now: each column, each filter             | each design, in each handled cell                                           |
| Group filter for other columns            | the default column in each cell; the others with a group                    |
| Default column only                       | the default column (both directions) in each cell                           |
| A: group filter always (added 2026-12-12) | the default column (both directions), only in the cells with a group filter |
| B: no parallel workers (added 2026-12-12) | as "Now", with the `_serial` designs in place of the others                 |

- An option is fit when each read that it permits is below the upper limit.
- The default column on the handled list with no group filter has no index that gives its
  order: the handled index starts with the group (lineage 0147). The plan shows if the read
  sorts all handled rows. If it does, the option "default column only" is not free, and the
  results say so.
- Options A and B were added before run a (2026-12-12). A comes from the developer's rule for
  a question with no answer in 30 minutes (see "Decisions applied"). B comes from smoke 3: each
  read with parallel workers took 26 to 28 ms at 4 CPU, and about 21 ms of it was the start of
  the workers. B sets `max_parallel_workers_per_gather = 0` on the routine, as `enable_sort`
  is set now, and works on RDS.
- The results rank the fit options by the reads that they permit, with the times. The
  developer decides open item 1.

### Runs

On the benchmark host, through the swarm adapter, one step alone:

1. Proof, not evidence, with `--sizes 1` and the name `rfc0053-dead-letter-sort-smoke`:
   `node .agents/qa/swarm.js micro dead-letter-sort <name> --sizes 1`.
2. Run a: `node .agents/qa/swarm.js micro dead-letter-sort rfc0053-dead-letter-sort-a`.
3. Run b, the repeat of the decision size: the same with `--sizes 10` and the name
   `rfc0053-dead-letter-sort-b`.
4. Run c, only when a cell of size 10 has a different verdict in runs a and b, or its control
   is not valid.

**Smoke 3 (set 2026-12-11, before it runs).** Smoke 2 showed two causes of noise: the quota of
0.5 CPU pauses each call in steps of 100 ms, and parallel plans use the quota faster. Smoke 3
runs at `CPU=4`, with the changes above:
`node .agents/qa/swarm.js micro dead-letter-sort rfc0053-dead-letter-sort-smoke3 --sizes 1 --cpu 4`.
It is proof, not evidence. Run a starts with this method only when each of these is true, and
the developer approves `CPU=4` for runs a to c:

1. The throttled time is 0 in each measured round.
2. A round of the reference takes at least 800 ms in each cell.
3. The control median is from 0.98 to 1.02 in all 8 cells.
4. The index and the sort method of each design are the same as in smoke 2.

If the gate fails with no throttled time, the method gets no more changes. The developer then
decides between a control range for this step, set before run a with its cause, and a
decision on the plans alone.

**Result of smoke 3 (2026-12-12).** Not evidence. Gate lines 3 and 4 pass: each control is
from 0.997 to 1.002, and each plan is the same as in smoke 2. Lines 1 and 2 fail:

- Line 1: the `root` and `event` designs were throttled in 3 cells (3 to 13 rounds). They read
  4,000 to 26,000 log blocks in each call. Probable cause, not verified: the I/O workers of
  PostgreSQL 18 run with the parallel workers, so 6 processes run against 4 CPUs.
- Line 2: three reference rounds took 540 to 797 ms. The warm-up call is slower than a steady
  call, so the calls were too few.

The gate failed with throttled time, so the stop rule permits one more change.

**Change after smoke 3 (2026-12-12, before smoke 4).** The rules, the cells, the seed, the
rounds, the control range and the limit do not change.

1. **Calls in two stages:** the minimum of 3 warm-up calls gives a first number of calls for
   a round of 1200 ms. One round of each design with that number, in the balanced order and
   not recorded, gives its real time. The calls are the first number times 1200 ms over that
   time, rounded up, at least 3 and at most 2000. The control has the calls of the reference.
2. **Quota:** `CPU=8`, the maximum of the option.
3. **Record:** `io_method`, `io_workers` and `max_parallel_workers_per_gather` in `settings`.
4. **Designs:** the five `_serial` designs of option B: each column ascending, with a copy of
   the routine that sets `max_parallel_workers_per_gather = 0`.

**Smoke 4 (set 2026-12-12, before it runs).**
`node .agents/qa/swarm.js micro dead-letter-sort rfc0053-dead-letter-sort-smoke4 --sizes 1 --cpu 8`.
Its gate is lines 1 to 4 of smoke 3, with the same numbers. Line 4 applies to the designs of
smoke 2. Smoke 4 is the last change of the method: if a line fails, for any cause, the method
gets no more changes and the developer decides.

**Result of smoke 4 (2026-12-12).** Not evidence. The gate passes: the throttled time is 0
in each measured round of each design; each reference round takes 1112 ms or more; each
control is from 0.995 to 1.001; and each plan of the designs of smoke 2 is the same. So runs
a and b use this method, at `CPU=8`:
`node .agents/qa/swarm.js micro dead-letter-sort rfc0053-dead-letter-sort-a --cpu 8` and the
same with `--sizes 10` and the name `rfc0053-dead-letter-sort-b`. Settings: `io_method`
`worker`, `io_workers` 3, `max_parallel_workers_per_gather` 2.

**Throttle rule for runs a to c (set 2026-12-12, before run a).**

- A cell is valid only when its control is in range, and its reference and its control have no
  throttled round.
- The times of another design are evidence only when it has no throttled round. If it has one,
  its times are marked and are not evidence. Its plan stays evidence.
- A marked design that an option needs in a handled cell of size 10 counts as "not valid" for
  the rule of run c.

**Decisions applied (2026-12-12).** On 2026-12-11 the developer set a rule: a question with no
answer in 30 minutes takes the recommendation. These questions had no answer, so these
recommendations apply. The developer can change them before run a.

- Runs a to c use the CPU quota of the smoke that passes its gate (`CPU=8` after smoke 4), and
  not 0.5.
- Option A is added to the options table.
- In a cell that is not valid, only the times are excluded. The plans, the rows and the
  buffers stay evidence (SOP 0006: their margin is 0).

The reports go to `.agents/benchmarks/micro/`. With local Docker, the same runs are
`make bench-micro STEP=dead-letter-sort [SIZES=...] OUTPUT=.agents/benchmarks/micro/<name>.json`.

## Results of runs a and b (2026-12-12)

Run a (`micro/rfc0053-dead-letter-sort-a.json`, sizes 1 and 10) and run b
(`micro/rfc0053-dead-letter-sort-b.json`, size 10) ran on sds-01 at commit `1206700`, with the
method of smoke 4. The database had `CPU=8` and 1 GiB, not the 0.5 CPU of the seed section
(see "Decisions applied"). Run a took 178 minutes, and run b took 116 minutes.

### Validity of runs a and b

- All 24 cells are valid: each control is from 0.991 to 1.003.
- No round of a design has throttled time.
- Each design returned the rows of the plain query. The seed has the planned numbers of open
  and handled dead letters at each size.
- The host load (1 minute) at the start and the end was 5.9 and 2.9 in run a, and 2.5 and 3.1
  in run b.
- At size 10, each of the 96 designs (8 cells × 12) is on the same side of the upper limit in
  both runs, and no design has the limit inside its p25 to p75. So run c is not necessary.

### Upper limit

| Size | Run | Longest accepted read | Upper limit |
| ---- | --- | --------------------- | ----------- |
| 1    | a   | 1.715 ms              | 3.43 ms     |
| 10   | a   | 28.9 ms               | 57.8 ms     |
| 10   | b   | 28.9 ms               | 57.9 ms     |

- At size 10, the accepted reads start parallel workers. `Gather Merge` gives its first row
  after about 25 ms, and the index scan below it takes about 1 ms.
- The same read without workers (`dead_lettered_serial`) takes 1.82 to 1.88 ms.
- So the limit of size 10 includes the start of the workers. The limit was set before the
  runs, and it does not change.

### Handled list at size 10

Median time in ms, run a / run b. A value in bold is above the upper limit of its run.

| Design                  | No filter       | Large group     | Small group | Large aggregate |
| ----------------------- | --------------- | --------------- | ----------- | --------------- |
| Matching rows           | 100,000         | 49,827          | 5,573       | 39,995          |
| `dead_lettered`         | **2171 / 2330** | 28.7 / 28.6     | 1.83 / 1.84 | **1464 / 2207** |
| `dead_lettered_desc`    | **2302 / 2457** | 29.3 / 29.1     | 1.89 / 1.87 | **1506 / 2314** |
| `aggregate`             | **2179 / 2310** | **88.0 / 1175** | 27.6 / 27.5 | **1407 / 2150** |
| `root`                  | **3170 / 3827** | **2141 / 1922** | 31.6 / 32.1 | **2524 / 2480** |
| `event`                 | **3194 / 3822** | **2142 / 1924** | 32.3 / 32.6 | **2513 / 2482** |
| `consumer_group`        | 11.3 / 11.4     | 11.7 / 11.8     | 27.6 / 27.4 | 43.7 / 43.3     |
| `dead_lettered_serial`  | **4224 / 3963** | 1.84 / 1.83     | 1.83 / 1.82 | **5459 / 5523** |
| `aggregate_serial`      | **4155 / 3968** | **5518 / 2192** | 30.7 / 31.2 | **1321 / 2162** |
| `root_serial`           | **4144 / 3964** | **5512 / 2191** | 30.7 / 31.3 | **5444 / 5507** |
| `event_serial`          | **4068 / 3974** | **5529 / 2199** | 30.3 / 30.8 | **5438 / 5499** |
| `consumer_group_serial` | 11.2 / 11.5     | 11.7 / 11.7     | 29.6 / 30.7 | 23.2 / 23.7     |

### Fit of the options of open item 1

| Option                         | Verdict, runs a and b | Slowest read that it permits (run a / run b)           |
| ------------------------------ | --------------------- | ------------------------------------------------------ |
| Now: each column, each filter  | Not fit               | `event` / `root`, no filter: 3194 / 3827 ms            |
| Group filter for other columns | Not fit               | Default column descending, no filter: 2302 / 2457 ms   |
| Default column only            | Not fit               | Default column descending, no filter: 2302 / 2457 ms   |
| A: group filter always         | Fit                   | Default column descending, large group: 29.3 / 29.1 ms |
| B: no parallel workers         | Not fit               | A `_serial` design: 5529 / 5523 ms                     |

- Option A permits only the reads that give the limit, and their descending form. The runs
  cannot make it not fit. The evidence is that each other option permits a read of 2.3 s or
  more.
- The default column with no group filter sorts all 100,000 handled rows, as the plan
  expected. So "default column only" and "group filter for other columns" are not fit.
- Option B is not fit. Where a read must sort, the routine without workers is slower in most
  cells.
- The times are for `CPU=8`. A read that is too slow at 8 CPUs is also too slow at 0.5 CPU. A
  read that is fit at 8 CPUs is not proven fit at 0.5 CPU: with workers, the read of option A
  uses 3 processes and gets quota pauses (smoke 2).

### Open list at size 10

Median time in ms, run a / run b. A value in bold is above the upper limit of its run.

| Design                  | No filter       | Large group     | Small group     | Large aggregate |
| ----------------------- | --------------- | --------------- | --------------- | --------------- |
| Matching rows           | 50,000          | 24,913          | 2,789           | 19,973          |
| `dead_lettered`         | 28.7 / 28.6     | 28.8 / 28.6     | 28.9 / 28.9     | 28.8 / 28.8     |
| `dead_lettered_desc`    | 29.0 / 28.4     | 29.2 / 28.8     | 28.8 / 29.1     | 28.8 / 28.8     |
| `aggregate`             | 45.5 / 46.2     | 45.0 / 45.1     | 2.23 / 2.21     | 43.1 / 43.0     |
| `root`                  | **1972 / 2212** | **1171 / 1071** | 26.5 / 26.4     | **91.4 / 92.5** |
| `event`                 | **1970 / 2215** | **1166 / 1067** | 26.5 / 26.4     | **91.0 / 92.4** |
| `consumer_group`        | 18.9 / 19.3     | 19.6 / 19.7     | 27.4 / 27.4     | **88.5 / 280**  |
| `dead_lettered_serial`  | 1.82 / 1.82     | 1.88 / 1.85     | 1.86 / 1.85     | 1.87 / 1.85     |
| `aggregate_serial`      | **3792 / 227**  | **94.6 / 79.6** | 2.19 / 2.19     | **110 / 108**   |
| `root_serial`           | **5039 / 5477** | **4672 / 2314** | 10.2 / 7.11     | **204 / 202**   |
| `event_serial`          | **5208 / 5498** | **4680 / 2260** | 10.0 / 6.87     | **202 / 202**   |
| `consumer_group_serial` | 18.8 / 19.2     | 19.6 / 19.8     | **1359 / 1144** | **88.4 / 271**  |

- The default column takes about 29 ms with workers in each cell, and 1.8 to 1.9 ms without.
- `root` and `event` are above the limit in each cell but the small group. The options table
  has no row for the open list.

### Size 1 (run a)

Median time in ms. A value in bold is above the upper limit of 3.43 ms.

Open list:

| Design                 | No filter | Large group | Small group | Large aggregate |
| ---------------------- | --------- | ----------- | ----------- | --------------- |
| Matching rows          | 5,000     | 2,446       | 284         | 1,999           |
| `dead_lettered`        | 1.65      | 1.71        | 0.63        | 1.72            |
| `dead_lettered_desc`   | 1.69      | 1.76        | 0.66        | 1.75            |
| `aggregate`            | **3.63**  | 1.97        | 0.80        | **27.1**        |
| `root`                 | **41.0**  | **26.3**    | 0.80        | **26.1**        |
| `event`                | **40.6**  | **26.2**    | 0.74        | **26.3**        |
| `consumer_group`       | **18.6**  | **19.3**    | 0.67        | 2.00            |
| `dead_lettered_serial` | 1.64      | 1.69        | 0.61        | 1.70            |

Handled list:

| Design                 | No filter | Large group | Small group | Large aggregate |
| ---------------------- | --------- | ----------- | ----------- | --------------- |
| Matching rows          | 10,000    | 4,895       | 567         | 3,976           |
| `dead_lettered`        | **27.5**  | 1.68        | 1.02        | **27.6**        |
| `dead_lettered_desc`   | **27.5**  | 1.72        | 1.04        | **27.7**        |
| `aggregate`            | **27.4**  | **27.2**    | 1.38        | **27.5**        |
| `root`                 | **46.9**  | **26.3**    | 1.39        | **35.9**        |
| `event`                | **45.8**  | **26.3**    | 1.27        | **36.5**        |
| `consumer_group`       | **28.8**  | **27.1**    | 1.12        | **28.9**        |
| `dead_lettered_serial` | **64.0**  | 1.67        | 1.00        | **40.1**        |

- Each read that starts workers takes 26 ms or more. A sort of a few hundred rows without
  workers takes 0.7 to 1.4 ms.
- The other `_serial` designs are in the report.

### Plans at size 10

- **Default column, open list, and handled list with a group:** the list index gives the
  order, with no sort. The planner starts 2 workers (1 in the small group of the open list,
  none in the small group of the handled list).
- **Default column, handled list, no group filter:** no index gives the order. The read gets
  all 100,000 handled rows with a bitmap that does not fit in `work_mem` (4 MB), so it tests
  4.2 million rows again. It reads about 106,000 blocks, and sorts on disk (about 10 MB).
- **`root` and `event`:** each matching row is joined to the log before the limit. The plan is
  a hash join with a scan of the whole log (207,934 blocks), or one lookup in the log for each
  row (up to 600,000 blocks). Without workers, the hash join writes 250 to 380 MB of temporary
  files.
- **`consumer_group`:** the read follows the primary key and removes the rows that are not
  dead letters: 115,751 to 514,502 rows for 1,001 dead letters. Its time depends on where the
  dead letters are in the key. The seed spreads them evenly.

### Differences between runs a and b at size 10

- **Different plan:** 9 of the 96 designs have a different join plan in run b. All 9 join each
  matching row to the log, and all 9 are above the limit in both runs. Each run seeds and
  analyzes its own database, and the statistics come from a random sample.
- **Same plan, different time:** 10 more designs differ by more than 25 %, from 0.06 to 13
  times, with the same plan and the same blocks. Examples: `aggregate_serial` on the open list
  with no filter (3792 and 227 ms), and `aggregate` on the handled list with the large group
  (88.0 and 1175 ms).
- **Cause:** most of these designs read 20,000 blocks or more in each call. The log has
  1.6 GB, and the database has 1 GiB, so the time depends on the blocks that are in memory. A
  round of such a design is the median of 3 calls, and slow and fast calls occur in one round.
- **Effect:** for these designs, the verdict and the blocks are evidence. The time is not a
  steady value.

### Proposal for the developer

1. **Open item 1: option A.** The handled list always needs the group filter, and sorts by the
   dead-lettered time only, in both directions. It is the only fit option in both runs.
   - 2026-12-21: issue #29 puts the history of all groups first. Option A is now the
     fallback (see "Cross-group history of the handled dead letters").
2. **New, outside the options table: no parallel workers for the default column.** At size
   10, the default column takes 1.82 to 1.88 ms without workers and 28.6 to 28.9 ms with them
   (ratio 0.064, in 5 cells and both runs). At size 1 the two are equal (0.97 to 0.99). Set it
   only in the branch of the default column: for the other columns, the routine without
   workers is slower in most cells. Only the ascending order was measured.
3. **New open item: the other columns on the open list.** `root` and `event` are above the
   limit with 2,446 open dead letters or more in the result, at both sizes. The developer
   decides if the open list keeps these columns, or if it gets a rule as the handled list.

With proposals 1 and 2, each read that the handled list permits takes about 1.8 ms at size 10,
with one process.

## Cross-group history of the handled dead letters (issue #29, 2026-12-21)

### The issue

[Issue #29](https://github.com/superhero/eventlog/issues/29) (the developer, 2026-12-21)
decides:

- **D1.** The first priority is one list of the handled dead letters of all groups, in the
  order of the dead-lettered time. An incident can make dead letters in several groups, and
  the portal can show them together. Thus proposal 1 (option A) is not the standing proposal.
  It stays the fallback.
- **D2.** Evaluate the other sort columns (aggregate, root, event and group) apart from the
  timeline.
- **D3.** Compare the alternatives in this order:
  1. a partial index on `(consumer_dead_lettered_queued_event, event_id)` for the handled
     rows, as the index of the open list (`lineage/0080`);
  2. filter and order the queue on its own columns before the limit and the join with the
     log;
  3. a read projection with the root and the event, only if these sort columns stay
     expensive.
- **D4.** The evidence: correctness (compare the group and the event ID together, with a tie
  at the page cut, and a consistent final group tie-breaker where needed), performance (the
  cells of this RFC against their upper limits, plus a group with an aggregate and sparse
  matches), parallel workers (the descending order without workers), and cost (queue
  throughput, a failure burst, storage and replay).

The issue does not change `lineage/0083`, and it adds no index and no projection to the
lineage.

| Open item | State                  | Missing evidence                                                       |
| --------- | ---------------------- | ---------------------------------------------------------------------- |
| 1         | Open; D1 gives the aim | Stage 1, then stage 2                                                  |
| 3         | Open                   | The descending order without workers; a serial read with the new index |
| 4         | Open                   | Stages 2 and 3                                                         |

### Findings before the experiment

- **F1 (fact).** The order of the read is not total. The key of `consumer_queues` is the
  group and the event ID, but the tie key of the read is the event ID only (`lineage/0083`,
  the two order texts). One event in two groups gives a tie on the aggregate, the root and the
  event, and on the time when the two times are equal. The seed of `dead-letter-sort` has
  one queue row for each event, and its row check compares the event IDs only
  (`deadLetterSeed` and `deadLetterReads` in `qa/microbench.js`). pgTAP has no tie case. The
  portal shows 1000 rows of 1001 (`listLimit`, `src/portal/server/api.ts`).
- **F2 (expectation, smoke gate line 4).** With an aggregate filter and no group filter,
  `consumer_queue_list_filters` (`lineage/0113`) makes a range on the aggregate and puts it
  first in the order. Then a time index cannot give the order. A candidate needs an equality
  on the aggregate.
- **F3 (expectation, smoke gate line 4).** With sorting off, an index with two keys cannot
  give an order with three keys. A total order needs an index with three keys, or an
  incremental sort.
- **F4 (expectation, Claude Code).** A merge of the first rows of each group gives the
  timeline from the index of `lineage/0147`, with no new index. This is the form of the
  consumer filter in `lineage/0113`. The groups must come from the handled index, because a
  group goes out of `consumer_groups` with its last subscription (`lineage/0015`).

### Stages

1. **Timeline:** the handled list of all groups, in the order of the time.
2. **Sort columns on queue fields:** aggregate and group with the queue ordered first, and
   open item 4 on the open list during a failure burst.
3. **Root and event:** a read projection, and its cost.

Each later stage gets its method in this RFC before its run.

### Benchmark plan of stage 1 (set 2026-12-21, revised 2026-12-26 before any run)

The text below is the revised plan. "Revision of the plan" gives each change and its reason.

- **S1. Step.** A new step `dead-letter-history` in `qa/microbench.js`. The step
  `dead-letter-sort` does not change: its seed checks exact counts. `SIZES` is one size from 1
  to 10 (millions of events), default 10. The step runs only when `STEP` names it. The step
  pauses each job of pg_cron before its seed, and autovacuum is off on `log` and
  `consumer_queues`.
- **S2. Seed.** The seed of `dead-letter-sort`, with no change. Then tie rows, only for the
  cells of S4 with no group filter: the open list with no filter and with the large
  aggregate, and the handled list with no filter, the large aggregate and the small
  aggregate.
  - For each of these cells and each direction of the time order, the event at rank 1000
    gets a queue row in two more groups, from the groups 1 to 8. The large group and the small
    group get no tie row. The rows have the same aggregate, dead-lettered time, confirmed time
    and handled time. The tie covers ranks 1000 to 1002: the cut of the portal (1000) and the
    cut of the read (1001).
  - In a cell with fewer than 2000 rows, the tie is at the middle rank.
    One tie then serves the two directions.
  - The seed makes the ties from the widest filter to the narrowest, each from the rows as
    they are then. If the ranks of an order are already one event in three groups, the seed
    adds no row.
  - The seed inserts the rows in descending group order, so the heap order is against the
    tie-breaker. Then it makes the two indexes of S3, waits until no other session has a
    snapshot, and runs `VACUUM (FREEZE, ANALYZE)` one time.
  - The seed check stops the run if the counts are not the base plus the tie rows, if a
    handled row is not confirmed and dead-lettered, if the tie ranks of an order (1000 to
    1002, or the middle rank) are not one event in three groups, or if a page of the two tables
    is not all-visible after the vacuum.
- **S3. Two indexes of the benchmark only, never in `lineage/`.** Each has a second term in
  its predicate that the built routine does not imply. Thus the built routine cannot use it,
  and the reference and the candidates run in one database, round by round (expectation,
  smoke gate line 3).
  - `qa_micro_dl_handled_time_2 (consumer_dead_lettered_queued_event, event_id) WHERE
    consumer_handled_queued_event IS NOT NULL AND consumer_dead_lettered_queued_event IS NOT
    NULL`
  - `qa_micro_dl_handled_time_3 (consumer_dead_lettered_queued_event, event_id,
    consumer_group_name) WHERE consumer_handled_queued_event IS NOT NULL AND
    consumer_confirmed_queued_event IS NOT NULL`
  - Each candidate adds the term of its index to its predicate. The report records the build
    time and the size of both indexes, and the size of the index of `lineage/0147`.
- **S4. Cells.**
  - Open list (4): no filter, large group, small group, large aggregate.
  - Handled list (7): the same four, plus the small aggregate (`qa-dl-a1`, about 3 %), the
    large group with the large aggregate, and the small group with the small aggregate
    (below 1001 rows).
- **S5. Designs,** on the time column only. Each design is a copy of the text of the
  lineage, and the step stops if that text changed.
  - Open cells (7): `dead_lettered` (the reference), `control`, `dead_lettered_desc`,
    `dead_lettered_serial`, `dead_lettered_desc_serial` (new), `total_incremental` and
    `total_incremental_desc`. The last two are the built routine plus the group key, with the
    incremental sort on in the time branch.
  - Handled cells with a group filter (6): the five built designs and `index3`. With a group
    filter, each candidate is the built text with the term of its index, so one candidate is
    sufficient to show no regression.
  - Handled cells with no group filter (11): `dead_lettered`, `control`, `index2_ties` (the
    index with two keys and the built order: the proposal of the issue as written),
    `index2_incremental` and `index2_incremental_desc` (the index with two keys, and the
    group key by an incremental sort), `index3`, `index3_desc`, `index3_serial` and
    `index3_desc_serial` (the index with three keys, in the order time, event ID, group),
    and `merge` and `merge_desc` (F4). In each candidate, the aggregate filter is an equality.
    The merge finds the groups with one index lookup for each group, and limits the merged rows
    before the join with the log.
  - In the cell of the small aggregate, `index2_ties` and the two merges get only the row check and
    the plan, with no timed rounds: 8 designs have rounds. The merge reads 2.4 times the blocks of
    the index forms there (see the local check), so it is not fit there when no index form is fit.
  - Not in the step, from the round times of run b: the built `_serial` designs and the built
    `dead_lettered_desc` in the three handled cells with no group filter. The records show
    them not fit, and they cost about 22 to 26 minutes at 14 rounds.
- **S6. Row check,** before the timed rounds. The check compares the group and the event ID,
  in order, with a plain query: `ORDER BY` the time, the event ID and the group, each in the
  direction of the design, `LIMIT 1001`.
  - A design with the group key must be equal, or the run stops.
  - A built design and `index2_ties` must be equal on the event IDs, as now. The report
    records `total_order_equal` as true or false. This is the evidence for F1.
- **S7. Plans,** as now, plus the names of the indexes, and whether the plan has a Sort or
  an Incremental Sort. The control has its own plan, to prove equal work. `jit_ms` gives the
  time of the JIT compiler in that one call. It is recorded and not judged.
- **S8. Method.** The rounds of this RFC after smoke 4: the calls in two stages, a round of
  1200 ms, and a balanced order. A cell is valid only when all of these are true:
  1. The median ratio of the control is from 0.98 to 1.02 (no change).
  2. The 95 % interval of that median (`medianInterval` in `qa/pace-window.js`) is at most 0.04
     wide, the width of the range.
  3. The reference and the control have no throttled round (the throttle rule of runs a to c).
  4. The control has the indexes and the sorts of the reference in its plan.

  The rounds are whole sets of the balanced order: 44 for 11 designs, 32 for 8, 28 for 7 and 30 for
  6, also when a call is slow. The median of an even number of rounds is the mean of the two middle
  values. The environment: `CPUSET=4-6`, `CGROUP_PARENT=bench.slice` with the CPU reservation of SOP
  0019, no quota, 1 GiB. A report with `environment.problems` is not evidence. A run with
  the label `pinned` is not evidence.
- **S9. Runs,** through the adapter, one step only. No other QA run is on sds-01: the receipt
  must have `isolation.label` = `alone`.
  - Smoke, not evidence:

    ```sh
    node .agents/qa/swarm.js micro dead-letter-history rfc0053-history-smoke --sizes 1 \
      --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --timeout 110
    ```

    The report judges gate lines 1 to 4 (`gate`). The gate:
    1. Each cell is valid by S8, in all 11 cells.
    2. A round of the reference takes 800 ms or more.
    3. No built design uses an index of the benchmark. In the 8 earlier cells, the built
       designs have the index of the records, and a sort only where the records have one.
    4. In the cells with no group filter, the `index3*` designs read the index with three keys
       and have no sort. The `index2_incremental*` designs have an Incremental Sort and no full
       Sort. `index2_ties` reads the index with two keys and has no sort. The `merge*` designs
       read the index of `lineage/0147` and no index of the benchmark. In the cells with a
       group filter, `index3` reads the index of `lineage/0147` with no sort. The
       `total_incremental*` designs have an Incremental Sort and no full Sort in the open cells
       with no group filter, and no sort in the open cells with one.
    5. The minutes of the smoke (the adapter run) plus 60 are at most 140. If not, do not start
       run a: the developer decides.
  - Run a, then run b:

    ```sh
    node .agents/qa/swarm.js micro dead-letter-history rfc0053-history-a --sizes 10 \
      --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --timeout 165 \
      --deadline 190
    node .agents/qa/swarm.js micro dead-letter-history rfc0053-history-b --sizes 10 \
      --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --timeout 165 \
      --deadline 190
    ```

    Run c only by the rule of this RFC ("Runs"). All runs have the same commit.
  - The local form: `make bench-micro STEP=dead-letter-history SIZES=10 CPUSET=4-6
    CGROUP_PARENT=bench.slice OUTPUT=.agents/benchmarks/micro/<name>.json`. No new make
    target. `make help` and SOP 0006 get the step.
- **S10. Write cost** of an index, only when an index design is fit in runs a and b. A part
  in the form of the step `group-indexes`: the index is created and dropped between the
  rounds, with a control, and the endings finalized, dead-lettered and handled. Its method is in
  "Method of S10".
- **S11. Record.** The results, both verdicts, the process times and the observed resources
  go into this RFC. Then the method of stage 2 is set here, or the developer decides.

**Upper limit.** The rule does not change: two times the longest median of the reference in
the six accepted cells (open: no filter, large group, small group, large aggregate; handled:
large group, small group), at the same size, in the same run. The reference is the built
routine in the same run (SOP 0006). A candidate never gives the limit. The recorded limits
(57.8 ms in run a, 57.9 ms in run b, at `CPU=8`) stay as records. A read is fit only when it
is below the limit of its run and below 57.8 ms. The report gives both verdicts. The fixed limit
of 57.8 ms is a limit of size 10, so a report of another size gives only the first verdict.

**Comparison.** The ratio to the reference, round by round. Two designs are equally fit when
the p25 to p75 of their ratio includes 1.00.

**What each result decides.** Set before the runs. A form is `index2_incremental`, `index3`,
`index3_serial` or `merge`, with its two directions. A form is fit in a cell when its two
directions are fit there in the two valid runs of size 10. `index2_ties` is not a form when its
order is not total.

| Result                                                              | Decides                                                                                                                                    |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| The gate of the smoke passes                                        | Run a starts.                                                                                                                              |
| A gate line fails                                                   | No run a. Find the cause, and write it and the change here first.                                                                          |
| `total_order_equal` is false for a built design or `index2_ties`    | F1 is confirmed: the order needs the group key.                                                                                            |
| `index2_incremental` or an `index3` form is fit with no filter      | The timeline is possible with an index. S10 (the write cost) is next.                                                                      |
| `merge` is fit with no filter                                       | The timeline is possible with no new index, at 10 groups. Its cost for more groups is not measured: measure it before a choice of `merge`. |
| No form is fit with no filter                                       | No timeline with these designs. The fallback, option A, goes to the developer.                                                             |
| A form is fit with no filter, but not in a cell with an aggregate   | The developer decides if the timeline permits the aggregate filter without a group.                                                        |
| `index3` is not fit in a cell with a group filter                   | An index makes the built reads worse. The index forms are not fit.                                                                         |
| `dead_lettered_desc_serial` against `dead_lettered_desc`            | The missing part of open item 3: the descending order without workers.                                                                     |
| `total_incremental*` against the built design of the same direction | If the total order costs time on the open list.                                                                                            |

The developer decides open items 1 and 3 with these results.

**Environment.** RFC 0061 changed the environment to reserved CPUs with no quota. The records
in that environment:

| Report                                    | Size | CPUs   | Time    | Controls | Limit   |
| ----------------------------------------- | ---- | ------ | ------- | -------- | ------- |
| `isolation-accept-dead-letter-sort`       | 1    | `4-6`  | 57 min  | 8 of 8   | 3.54 ms |
| `micro-full-dead-letter-sort-s1-...-22a`  | 1    | `4,12` | 57 min  | 8 of 8   | 3.43 ms |
| `micro-full-dead-letter-sort-s10-...-22a` | 10   | `4,12` | 129 min | 8 of 8   | 87.9 ms |

On `4,12`, one core, the start of the workers takes about 44 ms, not 29 ms, so the limit is
higher. Do not compare a run on `4-6` with a run on `4,12`.

**Estimate (RFC 0064).** From the records, for the runs on `4-6`:

- The step has 2,728 design rounds of 1.2 s: 55 minutes. The three cells with a slow reference
  add about 24 minutes at size 10, because 3 calls of 2.2 s are longer than a round.
- In the cells with an aggregate, some candidates read 29,000 to 87,000 blocks in each call at size
  10 (see the local check). On the workstation, such a call took 2.3 to 3.5 s, and the reference
  3.1 to 3.8 s. On sds-01, the reference took 2.2 s, so these calls can add 25 to 50 minutes.
- Smoke: about 60 to 65 minutes. Run a and run b: about 100 to 135 minutes each. `make check` about
  10 minutes, 2 runs. S10 and stages 2 and 3: unknown.
- AI work: 350k to 600k tokens.

#### Revision of the plan (2026-12-26, before any run)

The plan did not agree with the present code in some points, and RFC 0070 and RFC 0071 found
causes of controls that were not valid. No limit that judges a result is less strict than before.

| Change                                          | Reason                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Event IDs and consumer IDs are `NUMERIC`        | Since `0470560` (2026-12-22). At the time of the plan, and in each report above, they were `UUID`. The read also returns the recorded time now. The indexes of S3 and the ties need no change. The records give the expected plans, not expected times, so gate line 3 compares the index and the sort, not the sort method. |
| The limit of 57.8 ms stays                      | It was set before the runs, and the reference of each run gives its own limit with the present keys. A read must be below both.                                                                                                                                                                                              |
| Jobs paused, a wait for snapshots, a check      | The sleep of a job holds a snapshot. A vacuum then cannot mark the new pages all-visible, and the work of a read can change in the run (RFC 0070). The step writes nothing after its vacuum, so each round reads the same rows.                                                                                              |
| Whole sets of the balanced order                | 28 or 14 rounds are not whole sets for 11 or 6 designs (22 and 6 orders). Then the control follows some designs more often.                                                                                                                                                                                                  |
| 44, 32, 28 and 30 rounds, never 14              | With 14 rounds, the interval of the control was up to 0.047 wide at size 10 (`handled_large_aggregate`, `4,12`). In a resample of the reference and the control of that cell as equal designs, 27 % of the runs are out of the range with 14 rounds and 6 % with 44. In runs a and b of 2026-12-12: 0 % with 44.             |
| The width of the interval is a validity rule    | A control with a wide interval cannot be judged (SOP 0006).                                                                                                                                                                                                                                                                  |
| Place in an index (RFC 0070, second cause)      | No change. It makes inserts cheaper, and the rounds only read. The reference and the control are the same call on the same rows.                                                                                                                                                                                             |
| `total_incremental*` with a group filter        | The built order of these cells starts with the group. PostgreSQL removes the second group key, so the plan has no Incremental Sort. The first gate line 4 expected one.                                                                                                                                                      |
| The merge limits its rows before the join       | The form of `lineage/0113` joins first. With 10 groups, that is 10,010 lookups in the log for 1,001 rows.                                                                                                                                                                                                                    |
| Ties only in the groups 1 to 8                  | Then the cells with a group filter keep the rows of the seed.                                                                                                                                                                                                                                                                |
| One size in each run, only when `STEP` names it | A second size would move the ranks of the first ties. A full micro run takes 8.2 hours without this step.                                                                                                                                                                                                                    |
| The exact commands, and `alone`                 | The default load limit and timeout of the adapter are not sufficient. SOP 0019 refuses a comparison of "alone" with "with neighbors".                                                                                                                                                                                        |
| Gate line 5: 140 minutes, not 110               | The rounds increased. The value sets only the start of run a, not the judgment of a result.                                                                                                                                                                                                                                  |

#### Local check of the step (2026-12-26, not evidence)

The step ran on the workstation with `CPU=4`, one set of rounds of 100 ms (a local change of the two
values, not committed), and other load. The times and the controls are not evidence. The rows, the
plans and the blocks do not depend on the load.

- **Size 1:** no error in 11 cells. Gate lines 3 and 4 pass. Lines 1 and 2 fail, as short
  rounds under load must do.
- **Size 10:** no error in 11 cells, and gate lines 3 and 4 pass. The step took 105 minutes, and 63
  of them were the small aggregate with 11 timed designs and 22 rounds. So that cell now has 8
  timed designs. This change was made before any run on sds-01.
- **The ties work:** `total_order_equal` is true for each design with the group key. It is false for
  the built designs and `index2_ties` in the cells with no group filter, with one exception: at size
  10 with no filter, the reference had another order than the control, which is the same call. So
  the built order can change from call to call. The seed added 18 rows at size 1 and 20 at size 10.
- **Blocks of one call at size 10,** handled list. The built read is `dead_lettered`:

| Cell            | Built read | `index2_incremental` | `index3_serial` | `merge` |
| --------------- | ---------- | -------------------- | --------------- | ------- |
| No filter       | 104,945    | 5,020                | 5,012           | 14,155  |
| Large aggregate | 104,952    | 6,484                | 6,477           | 29,040  |
| Small aggregate | 104,961    | 35,844               | 35,869          | 86,702  |

- **The small aggregate is the cell in doubt.** Each candidate reads the timeline until it has 1001
  rows of the aggregate, 3 % of the rows.
- **`merge` uses the JIT compiler** at size 10, because the planner expects about 100 groups and not
  10. The compiler took 16 to 830 ms of a call under load. The other designs do not use it.

#### First smoke on sds-01 (2026-12-27): the gate fails, and one change

Run `rfc0053-history-smoke`, commit `fe67c09`, receipt `4a3d1c25`, size 1, `alone`, 56 minutes, no
environment problem.

- **Lines 1, 3, 4 and 5 pass.** All 11 cells are valid, with controls of 0.9925 to 1.0050 and
  intervals of at most 0.028.
- **Line 2 fails in one cell:** in `handled_small_group_small_aggregate`, a round of the reference
  took 728 ms, not 800 ms or more.
- **Cause:** a round has at most 2,000 calls, and one call of this cell takes 0.36 ms. So the round
  cannot be longer. The other 10 cells use at most 1,512 calls, and their shortest round is 1,120 ms.
- **Change:** a round of this step has at most 5,000 calls. The round of 1,200 ms, the limit of 800
  ms and each other limit stay. The earlier step `dead-letter-sort` does not change.
- **Then:** the smoke runs again, as `rfc0053-history-smoke2`, with the commit of the change. Run a
  starts only when its gate passes.

#### Results of runs a and b (2026-12-27)

| Run                      | Receipt    | Size | Time   | Gate, lines 1 to 4 | Control medians |
| ------------------------ | ---------- | ---- | ------ | ------------------ | --------------- |
| `rfc0053-history-smoke2` | `1fc65dc5` | 1    | 57 min | pass               | 0.995 to 1.001  |
| `rfc0053-history-a`      | `106959ee` | 10   | 69 min | pass               | 0.995 to 1.006  |
| `rfc0053-history-b`      | `9d33d110` | 10   | 77 min | pass               | 0.995 to 1.008  |

All three runs have the commit `6844f80`, the label `alone` and no environment problem. The smoke
also passes line 5 (57 + 60 minutes). In runs a and b, all 11 cells are valid, no design has a
throttled round, and each design has the same verdict in the two runs. So there is no run c. The
upper limit is 58.8 ms in run a and 58.4 ms in run b, so the fixed limit of 57.8 ms decides. Each
design has the same verdict with both limits.

**Handled list with no group filter, size 10.** Median in ms, run a / run b, ascending. The
descending order has the same verdict in each cell.

| Design               | No filter     | Large aggregate | Small aggregate |
| -------------------- | ------------- | --------------- | --------------- |
| Built read           | 1,652 / 1,633 | 855 / 837       | 525 / 835       |
| `index2_incremental` | 2.13 / 2.12   | 2.58 / 2.57     | 75.8 / 1,091    |
| `index3`             | 28.6 / 28.6   | 29.5 / 29.3     | 90.6 / 630      |
| `index3_serial`      | 2.05 / 2.04   | 2.54 / 2.52     | 76.3 / 1,092    |
| `merge`              | 14.1 / 13.8   | 179 / 175       | not timed       |
| **Fit**              | all four      | the index forms | none            |

- **F1 is confirmed.** In the cells with ties, `total_order_equal` is false for the built read, for
  `index2_ties` and for the built designs of the open list. In `handled_none`, one of the reference
  and the control has the total order in run b, and they are the same call. Each design with the
  group key has the total order. So the order needs the group key, and `index2_ties`, the proposal
  of the issue as written, is not a form.
- **The timeline is possible with an index.** Each index form is fit with no filter and with the
  large aggregate. S10 is next.
- **`merge` is fit with no filter only.** With the large aggregate, a call takes 170 to 179 ms.
  In the calls that captured the plan, the JIT compiler took 105 to 120 ms.
- **No form is fit with the small aggregate.** Each index form reads about 36,000 blocks (280 MB)
  to find 1,001 rows of the aggregate, and removes about 30,800 rows by the filter. In run b, the
  ascending index forms took 1.09 s, slower than the built read. The plans are the
  same as in run a, the two serial forms read the same blocks, and most of the blocks are not in
  `shared_buffers`. The probable cause is that the page cache of the container did not keep these
  blocks in run b: that run read 73 GB more from the disk (507 GB against 434 GB). The verdict does
  not depend on it, because 75.8 ms is also above the limit.
- **The index does not make the built reads worse.** With a group filter, `index3` has the same
  index, no sort and the same verdict as the built read. In the two cells with a small group it is
  1.6 to 3.7 % slower (at most 0.08 ms).
- **Open item 3, the descending order without workers:** 2.1 to 2.7 ms, against 28.6 to 30.0 ms with
  workers, in each cell where the built read starts workers. In `open_small_group`, the built read
  took 2.1 ms with no worker in run a, and 28.5 ms with one worker in run b. The code and the seed
  are the same, so the planner can change this read after an `ANALYZE`. The read without workers is
  2.2 ms or less in both runs.
- **The total order on the open list costs no measurable time.** The median of each
  `total_incremental*` design is at most 1.4 % from the built design of the same direction.
- **Size of the indexes at 100,012 handled rows:** two keys 3.2 MB, three keys 4.1 MB, and the index
  of `lineage/0147` 6.6 MB. Each build took less than 1 s.

**Limits of this evidence.** The seed has 10 groups, one shape of the aggregates and one server with
1 GiB of RAM. The reads run on a queue with no writes.

**For the developer** ("Results of S10" has the full proposal):

- **Item 1:** the timeline of all groups is possible with one more index. By the table above, the
  developer decides if the timeline permits the aggregate filter without a group, because a sparse
  aggregate is not fit. Proposal (Claude Code): an index form without workers, with the aggregate
  filter only together with a group filter. S10 compares the write cost of the two indexes. An
  index that starts with the aggregate is not measured.
- **Item 3:** proposal (Claude Code): the time order runs without workers in the two directions, on
  the open list and on the handled list.

#### Method of S10, the write cost of the index (set 2026-12-27, before the runs)

Claude Code set the method and the limits. The developer did not review them.

**Step.** `handled-index-cost` in `qa/microbench.js`, only with `STEP`. The code and the rules are in
`qa/handled-index-cost.js`.

- **Seed:** one group with 100,000 finalized events and 100,000 handled dead letters, as many handled
  rows as at size 10 of `dead-letter-history`. The jobs of pg_cron are paused, and autovacuum is off.
- **Item:** one queued event, with each call in its own transaction: the publication, the
  confirmation, and the ending. The ending `handled` is a dead letter, and then the call that marks
  it as handled. Only this ending adds an entry to the index. The commits wait for no flush of
  the WAL.
- **Designs:** `without` (the lineage), `control` (the same again), `index2` and `index3` (the two
  indexes of S3).
- **The same DDL before each round:** `without` and `control` create the index with three keys and
  drop it before the round. The first text of S10 had a control index with no entry. That index hides
  the cost of the test of a predicate on each change of a queue row, and a new index has this cost
  in each ending.
- **Rounds:** 4 warm-up rounds and 40 measured rounds of 400 items, for each ending and design, in a
  balanced order. Each round starts with a vacuum of the queue.
- **Record:** the time of each call, the WAL of each item, and the size of the index. The WAL does not
  depend on the load of the host. At the end, the step counts the rows of each ending, and stops
  with an error if a round did less work.

| ID  | Rule                                                                                                                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1  | An ending is valid when the median ratio of its control is from 0.98 to 1.02, the 95 % interval of that median is at most 0.04 wide, and no round is throttled. The report has no environment problem |
| W2  | Upper limit, `finalized` (each event that succeeds): the median ratio of the item over `without` is at most 1.03                                                                                      |
| W3  | Upper limit, `dead_lettered` (a burst of failures): at most 1.03                                                                                                                                      |
| W4  | Upper limit, `handled` (one call for each dead letter that a service or a person handled): at most 1.10                                                                                               |
| W5  | An index is fit when it passes W2, W3 and W4 in two valid runs. When a verdict is different in the two runs, or an ending is not valid, one run c decides                                             |
| W6  | When the two indexes are fit, the reads and the size decide between them. When none is fit, option A goes to the developer                                                                            |

The value 1.03 is the limit of L2 in RFC 0069 for a cost that each event pays. The value 1.10 is
higher, because this ending is rare and does not decide the throughput of the queue.

**Not measured by S10:** more than one session, and a replay. A replay makes the same change of the
row for each event, so its cost has the same causes.

**Commands,** with the CPU reservation of SOP 0019, `alone`, and the same commit for each run:

```sh
node .agents/qa/swarm.js micro handled-index-cost rfc0053-index-cost-a \
  --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --timeout 90
node .agents/qa/swarm.js micro handled-index-cost rfc0053-index-cost-b \
  --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --timeout 90
```

The local form is `make bench-micro STEP=handled-index-cost CPUSET=4-6 CGROUP_PARENT=bench.slice`.
Estimate: about 25 minutes for each run. One local run took 21 minutes, with other load on the
workstation. It is not evidence for the times: two of its three controls are not valid. The counts of
the rows are correct. The WAL of an item with an index is at most 0.2 % from the reference when the
event ends finalized or dead-lettered, and 1.0 to 1.4 % more when it ends handled.

#### Results of S10 (2026-12-27)

Runs a, b and c have the commit `5ed2574`, the label `alone` and no environment problem. Each run
took 11 minutes. The receipts are `0449ccbe`, `c9f7bb0f` and `f09a89b2`.

**The two indexes are fit: W2, W3 and W4 pass.** Each ending has two valid runs or more. Run c was
necessary (W5), because the ending `handled` is not valid in run b: the interval of its control is
0.0405 wide, and the limit is 0.04. No verdict is different between valid runs.

Median ratio of the item over `without`, run a / b / c:

| Ending          | `without`       | `control`                 | `index2`                  | `index3`                  | Limit |
| --------------- | --------------- | ------------------------- | ------------------------- | ------------------------- | ----- |
| `finalized`     | 1.76 to 1.77 ms | 0.990 / 1.000 / 1.000     | 0.998 / 1.007 / 0.996     | 0.997 / 1.000 / 0.993     | 1.03  |
| `dead_lettered` | 1.71 to 1.72 ms | 1.000 / 0.994 / 0.998     | 0.999 / 0.992 / 1.001     | 0.999 / 0.999 / 1.003     | 1.03  |
| `handled`       | 2.07 to 2.10 ms | 1.012 / not valid / 1.004 | 1.010 / not valid / 1.010 | 1.003 / not valid / 1.011 | 1.10  |

- **Time:** no ending shows a cost above the difference of the control.
- **WAL:** no measurable change for `finalized` and `dead_lettered`. An item that ends `handled` writes
  1.0 to 1.2 % more with `index2`, and 1.4 to 1.5 % more with `index3`.
- **Size at 170,400 handled rows:** `index2` 5.4 MB, `index3` 8.5 MB. That is about 32 and 50 bytes
  for each handled row, and handled rows only grow.

**Proposal for the developer (Claude Code).** W6: the two indexes are fit, and their reads are almost
equal (2.0 to 2.1 ms with no filter).

1. **Item 1:** build the index with three keys (time, event ID, group). It gives the total order with
   no sort, so the routine keeps its settings. The index with two keys is smaller, but it needs the
   incremental sort in this branch. The aggregate filter on the handled list then needs a group
   filter, because a sparse aggregate is not fit.
2. **Item 3:** the order of the dead-lettered time runs without parallel workers, in the two
   directions, on the open list and on the handled list.
3. **The tie order:** the group becomes the last key of the order. F1 is an error of the present list
   also on the open list.

The build must check the plans again. The benchmark indexes have a second term in their predicate,
and an index of the lineage does not need it.

### Built: the history of all groups (2026-12-27)

The developer accepted the change of item 3, and told Claude Code to proceed with item 1.

- **Index:** `lineage/0203`, with the time, the event ID and the group, for the handled rows.
- **Order:** the group is the last key of each order, on the two lists and for each column (F1). On
  the open list, an incremental sort adds it. On the handled list, the index has it.
- **Workers:** the dead-lettered time starts none. The other columns keep the default of the session,
  because most of them are slower without workers ("Proposal for the developer", 2).
- **Different from the proposal of S10:** the aggregate filter with no group stays on the handled list.
  To refuse it removes a read that works now. A large aggregate is now fast (2.5 ms at size 10). A
  sparse one stays above the limit (76 to 1,092 ms at size 10), as before.
- **Plans, checked on the lineage at 3 million events** (a local container, so the times are no
  evidence): the time order has no worker and no full sort in each cell with no filter, an aggregate
  or a group. The history of all groups reads the new index, forward and backward, and each group
  filter keeps its index.
- **History of a consumer, found by this check:** with the new index, the filter on a consumer alone
  read all handled rows again for each group of the consumer. A range on the group now keeps this
  read on the index by group.
- **Benchmark steps:** `dead-letter-history` and `handled-index-cost` compared copies of the earlier
  routine, so they are removed. The commits `6844f80` and `5ed2574` have them.

### Built: the sort by aggregate and group (stage 2, 2026-12-27)

The queue has the aggregate and the group. Thus the read sorts the queue rows first, and only the
rows of the answer read the log.

**Method:** one comparison of the routine before and after the change (round 1 of SOP 0022). A local
container with 4 CPUs and 2 GiB, 10 million events, 50,000 open and 100,000 handled dead letters, a
row limit of 1,001, and the median of 3 reads after 1 warm-up. Each read stops after 20 s. The two
versions gave the same rows in each cell where the two finished. The host was not isolated, so only
large differences are evidence.

Time in ms, with the default workers:

| List    | Filter            | Sort        | Before   | After |
| ------- | ----------------- | ----------- | -------- | ----- |
| Open    | A consumer        | Group       | > 20,000 | 29    |
| Open    | A consumer        | Aggregate   | 149      | 52    |
| Open    | A large aggregate | Group, down | 6,039    | 132   |
| Open    | A large group     | Aggregate   | 259      | 23    |
| Open    | None              | Aggregate   | 118      | 133   |
| Open    | None              | Group       | 61       | 54    |
| Handled | A consumer        | Group       | 17,723   | 1,422 |
| Handled | None              | Group       | 43       | 37    |
| Handled | None              | Aggregate   | 1,726    | 1,712 |

- **Cause of the slow reads:** the plan read an index in the order of the group until it found the few
  matching rows. An expression as the sort key prevents this. A first version did it for each open
  read, and made the reads with no filter slower (118 to 519 ms). Thus only a consumer filter, and an
  aggregate filter with the order of the group, use it.
- **The history of an aggregate keeps the join with the log.** Without the join, the plan starts no
  workers, and the read takes 3.8 s and not 1.8 s.
- **Still slow:** the handled list by aggregate, 1.7 s with no filter. It needs one more index that
  each handled dead letter writes. No one asked for this order of the history, so it is not built.

### Stage 3: root and event

A sort by root or event reads the log for each matching dead letter: about 2 s at 50,000 open dead
letters, and 1 s in a large group. A fast sort needs the root and the event in the queue or in a new
projection, thus more work for each write or each dead letter.

**Recommendation (Claude Code):** keep the two columns on the open list as they are, and build no
projection. So many open dead letters are a failure burst, and a wait of 2 s is acceptable then.

### Decision on the issue

The plan and the results of stage 1 are in this RFC, and the work is in the backlog item
`dead-letter-sort-bench`. Open items 1 and 3 are done. Stage 2 is built. Open item 4 needs a decision.
