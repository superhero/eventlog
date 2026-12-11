# RFC 0053: Sortable dead letter list

2026-12-07 · Developer and Claude Code · Outcome: option A built for the admin portal
(RFC 0051), benchmark plan set (2026-12-11), not run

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

1. **Handled dead letters.** The handled list only grows. An in-memory sort of that list
   can be slow. The read now allows each column for the handled list. Options: allow only
   the default column for the handled list, or require the consumer group filter for the
   other columns. The developer decides after item 2.
2. **Benchmark.** Measure the in-memory sort with many open and many handled dead letters
   (ADR A09). Not done yet.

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

| Option                         | Reads that it permits on the handled list                |
| ------------------------------ | -------------------------------------------------------- |
| Now: each column, each filter  | each design, in each handled cell                        |
| Group filter for other columns | the default column in each cell; the others with a group |
| Default column only            | the default column (both directions) in each cell        |

- An option is fit when each read that it permits is below the upper limit.
- The default column on the handled list with no group filter has no index that gives its
  order: the handled index starts with the group (lineage 0147). The plan shows if the read
  sorts all handled rows. If it does, the option "default column only" is not free, and the
  results say so.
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

The reports go to `.agents/benchmarks/micro/`. With local Docker, the same runs are
`make bench-micro STEP=dead-letter-sort [SIZES=...] OUTPUT=.agents/benchmarks/micro/<name>.json`.
