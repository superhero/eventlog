# RFC 0055: Roots projection

2026-12-07 · Developer and Claude Code · Outcome: variant E chosen and built, step 4 open

## Problem

- The admin portal lists the roots of an aggregate and the timeline of one root (RFC 0051).
  `aggregate_read_roots` and `aggregate_read_events` read the log.
- The log has no index on the aggregate and the root. Thus each read scans the whole log,
  and the roots have offset pages.
- The developer does not want a new index on the log. The roots must be a projection,
  partitioned by aggregate and indexed by root (2026-12-07).
- A projection costs each append a trigger and a write. A benchmark must find the design
  with the lowest write cost that gives fast reads.

## What the reads need

| Read                  | Needs                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Roots of an aggregate | Each root once, its first and last event time, its last event, the number of roots, a sort by created or updated, pages |
| Timeline of a root    | The events of one aggregate and root, oldest first, with their bodies                                                   |

## Variants

Each variant is a projection that a trigger on the log updates in the append transaction,
from the event alone (ADR B02, SOP 0004).

| Variant                                   | Roots                                                                                                                                                                                                    | Timeline                                                                                                                                                        |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Now                                    | Scan the log                                                                                                                                                                                             | Scan the log                                                                                                                                                    |
| B. One table                              | `aggregate_roots`: one row for each aggregate and root, with the first and last event ID, the last event and the number of events. Primary key on the aggregate and the root.                            | Scan the log between the first and the last event ID of the root                                                                                                |
| C. Partitioned                            | As B, but a list partition for each aggregate, with the root as the key of each partition                                                                                                                | As B                                                                                                                                                            |
| D. Partitioned, with events               | As C                                                                                                                                                                                                     | Also `aggregate_root_events`: one row for each event, partitioned by aggregate, keyed by the root and the event ID. The timeline joins the log on the event ID. |
| E. Events only (added after steps 1 to 3) | No roots table. A loose index scan of the events table finds each root of a page with one descent of its key. Created, updated and the last event come from the first and the last event ID of the root. | The events table of D, `aggregates`.                                                                                                                            |

- **Sort columns.** Each variant has an index on the last event ID and one on the first
  event ID, for each aggregate. Thus the pages can be keyset pages (RFC 0054).
- **Partitions.** C and D create the partition of an aggregate at the registration of its
  first contract. The registration is rare, but `CREATE TABLE … PARTITION OF` takes a lock
  on the parent table. The benchmark measures its effect on the appends of the other
  aggregates.
- **Replay.** The partitions come from contract events, so a replay of the log makes them
  again (ADR B04). `qa/replay-structure.js` must accept them.
- **Timeline in B and C.** The scan between two event IDs is fast for a short-lived root.
  For a root with a long life, the range holds many events of other roots. D avoids this,
  but adds one row to each append.

## Benchmark plan (SOP 0006, ADR A09)

1. **Isolated write cost** (`make bench-micro STEP=roots`). In one session, in alternating
   rounds: the upsert of each variant alone, and the append with the trigger of each
   variant against the append without it. Microseconds per append.
2. **Reads** (same step). A log of 1 and 10 million events, over 20 aggregates, with
   100,000 roots in the largest one. The roots page (first page and page 100, both sorts)
   and the timeline of a short-lived root and of a long-lived root. Milliseconds per read.
3. **Partition creation.** Appends of other aggregates while a contract of a new aggregate
   is registered. The longest wait of an append.
4. **Overall** (`make bench PROFILE=capacity`). The capacity profile with the best variant
   against now, for the final decision. Since 2026-12-11, "now" is the same structure with
   the trigger dropped in the run database (`VARIANT=no-aggregates`), so both sides alternate
   in one run on the same seeds (ADR A09).

No other load runs on the machine during a measurement. The validity limits of SOP 0006 do
not change after a run.

## Step 4: rules, set before the run (2026-12-11)

The trigger stays: the idempotent append reads `aggregates` (RFC 0057). Thus step 4 measures
a cost, and the build without the trigger cannot ship.

- **Sides:** A is the build (`check`). B drops `project_aggregates` in each run database
  (`no-aggregates`). The run fails when a contract is idempotent.
- **Proof in each measurement:** `log_rows` and `aggregates_rows` from the window start, and
  `log_rows_per_event`. A has one `aggregates` row for each log row. B has none.
- **Host:** sds-01 (i7-11700KF, 16 threads) through the adapter. The database has 0.5 CPU and
  1 GiB. A run starts only when the 1-minute load is below 8. The other projects on sds-01
  give a load of 5 to 10 with 66 % of the CPU idle (2026-12-11), so the pairs decide the
  validity, not the load.
- **Cells:** `append-distinct`, `append-shared`, `publish-no-subscriptions`,
  `publish-history-1000`, `publish-history-1000000`, `publish-history-10000000`,
  `lifecycle-history-1000`, `lifecycle-history-1000000`, `lifecycle-history-10000000`
  and `publish-large-body`, at 1, 2 and 4 writers. The primary cells are the three appends
  at 1 writer: one log row for each event, and a small spread. The cells that switch between
  two costs (RFC 0036, OL3) are not in the list.
- **Runs:** run 0 builds the seeds and does not count. Runs 1 and 2 count, with
  `VARIANT=check,no-aggregates` and then `no-aggregates,check`. Each repetition alternates the
  order too.
- **Figures:** the database CPU for each committed event. For each cell: the median of the
  paired ratios A / B, with their minimum and maximum as the margin, and the cost for each
  log row, (A − B) / `log_rows_per_event`.
- **Validity:** a sample does not count with `generator_limited`, missing counters, an error,
  or a failed proof. A run does not count when its status is not `complete`. Both counted
  runs have the same `cache.volume`. `cpu_quota_saturated` is expected; it makes only the
  rate and the p95 void. A cell with a spread of the ratios above 20 % (SOP 0006, step 5) is
  unstable and has no result. At most 2 runs replace a run that does not count.
- **Result:** a cell shows a cost when all its paired ratios are above 1.00. Otherwise the
  cost is inside the margin.
- **Upper limit:** the trigger may add at most 50 % of the CPU for each event of the same
  write without it (B, same run). Above that, the projection costs more than half of an
  append, and the RFC records the cell and a next step.
- **Context, not a limit:** the isolated cost of step 2 (33 µs for a single append on the
  M5). The microseconds of two hosts are not compared.
- **Reference:** one full `PROFILE=capacity` run of A only gives the reference of this host,
  `main-<date>.json`, for the other items.
- **Not shown:** each call appends to root `'1'`, so the trigger writes one hot index page;
  the primary cells have empty partitions; the cost with many roots on a large partition
  comes only from step 2.

## Results of steps 1 to 3 (2026-12-07)

Report: `.agents/benchmarks/micro/rfc0055-roots.json`, commit 47e610f, 40 rounds, a
database limit of 0.5 CPU and 1 GiB. The host load was 2.6 at the start and 5.1 at the end.
The rounds alternate, and the control rows stay within 1 %, so the ratios are valid.

**Write cost, isolated (median, with p25–p75).** The base is a bare append of 20 µs on a
test log without the kernel. Thus the ratio is high, and step 4 gives the share of a real
append.

| Variant | Upsert alone    | Trigger cost for each append | Append over bare append |
| ------- | --------------- | ---------------------------- | ----------------------- |
| B       | 46 µs           | 44 µs (41–46)                | 3.2×                    |
| C       | 50 µs (1.08× B) | 47 µs (44–50)                | 3.3×                    |
| D       | 80 µs (1.76× B) | 77 µs (75–84)                | 5.0×                    |

**Reads (median ms).** The largest aggregate has 100,000 roots. A typical root has 4
events at 1M and 40 events at 10M.

| Read                                       | A at 1M     | A at 10M      | B at 10M | C at 10M | D at 10M |
| ------------------------------------------ | ----------- | ------------- | -------- | -------- | -------- |
| Roots page, first or page 100, either sort | 1,950–1,990 | 18,450–18,660 | 0.02     | 0.02     | As C     |
| Number of roots                            | –           | –             | 2.9      | 3.3      | As C     |
| Timeline, short-lived root                 | 292         | 3,193         | 0.09     | 0.09     | 0.09     |
| Timeline, typical root                     | 270         | 2,901         | 8.0      | 7.5      | 0.12     |
| Timeline, long-lived root                  | 212         | 3,114         | 2,914    | 2,875    | 0.15     |

- B and C read the roots pages in the same time. Each page reads 28 buffers.
- For a typical root, the scan of B and C grows with the log: 0.5 ms at 1M and 8 ms at
  10M. For a long-lived root, it reads the whole log range.
- D reads each timeline in less than 0.2 ms, at each log size.

**Size at 10M events.** The log has 3,426 MB. B has 74 MB, and C has 68 MB. The events
table of D has 1,877 MB, which is 55 % of the log.

**Partition creation (C and D).** Each round has about 30,000 appends of other aggregates.
In each round, also without DDL, about 24 appends wait for more than 10 ms, with a longest
wait of 63–122 ms. That is the noise of the host.

| DDL                                                   | DDL time   | Longest wait of an append during the DDL |
| ----------------------------------------------------- | ---------- | ---------------------------------------- |
| `CREATE TABLE … PARTITION OF`                         | 2–69 ms    | 9–69 ms                                  |
| The same, in a transaction that stays open for 100 ms | 104–108 ms | 105–107 ms                               |
| `CREATE TABLE`, then `ATTACH PARTITION`               | 1–5 ms     | 0.15–74 ms, within the noise             |

- An append waits for the whole transaction that creates the partition. Thus the
  registration must create the partition in a short transaction, or with `ATTACH
  PARTITION`.

## Decision

The developer chose variant E (2026-12-07):

- **One table.** `aggregates` has one row for each event: the aggregate, the root and the
  event ID. Its primary key is the aggregate, the root and the event ID. It is partitioned
  by list on the aggregate, with one partition for each aggregate and no default partition.
- **No roots table.** A roots table costs about 44 µs for each append, and the events table
  about 31 µs. Only the events table makes the timeline of a long-lived root fast, so E keeps
  only the events table.
- **Roots in root order.** The list of the roots is in root order only, with keyset pages.
  The sort by created or updated time and the number of roots go: they need the roots table.
- **ATTACH for the partition.** The registration of the first contract of an aggregate
  creates its partition with `CREATE TABLE`, then `ALTER TABLE … ATTACH PARTITION`. The
  appends of other aggregates do not wait for it (step 3).

How it is built:

| Part                         | Choice                                                                                                                | Reason                                                                                                                                                                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Table and trigger            | In the kernel                                                                                                         | The contract projection creates the partitions, and the first event of the setup gets its row (ADR B04).                                                                                                                                             |
| Trigger form                 | A row trigger after the insert, not `SECURITY DEFINER`                                                                | Each append entry point inserts one event in each statement, also a batch (RFC 0052). Thus a statement trigger with a transition table also runs once for each event, and it copies each body. No other trigger runs after the insert of each event. |
| Partitions                   | In the schema `aggregate_partitions`, which the owner owns                                                            | The tables of the public schema stay the projections. No role but the owner has a right on it (ADR C01).                                                                                                                                             |
| Partition name               | The first 35 characters of the aggregate, letters and digits only, and the first 8 hexadecimal digits of its MD5 hash | A replay gives the same name. A name of at most 44 characters keeps the names that PostgreSQL makes from it complete and unique. A name that another table holds rejects the registration.                                                           |
| Removal of the last contract | The partition stays                                                                                                   | The log keeps the events.                                                                                                                                                                                                                            |
| `aggregate_read_roots`       | `after_root`, `descending` and `row_limit`; no offset, sort column or count                                           | Each root of a page costs one descent of the key for the root, and two for its first and last event.                                                                                                                                                 |
| `aggregate_read_events`      | The event IDs of the root from `aggregates`, then the log by event ID                                                 | The read costs the same for each life of a root.                                                                                                                                                                                                     |

`make bench-micro STEP=aggregates` measures E as built: the trigger cost of each append,
alone and in a batch of 100, and the reads at 1 and 10 million events. Step 4 (`make bench
PROFILE=capacity`) confirms the cost in whole writes.

### Results of E as built (2026-12-07)

Report: `.agents/benchmarks/micro/rfc0055-aggregates.json`, 40 rounds. The host load was 4.4
at the start and 4.0 at the end. The control medians stay within 3 %, but the p25 of the
single appends is 0.81. Thus the spread of the single appends is wide.

| Write                    | Trigger cost for each append (median, p25–p75) |
| ------------------------ | ---------------------------------------------- |
| Single append            | 33 µs (28–40)                                  |
| Append in a batch of 100 | 21 µs (18–25)                                  |

| Read (median ms)           | 1M events | 10M events |
| -------------------------- | --------- | ---------- |
| Roots, first page          | 0.29      | 0.34       |
| Roots, page 100            | 0.30      | 0.35       |
| Timeline, short-lived root | 0.10      | 0.09       |
| Timeline, typical root     | 0.09      | 0.12       |
| Timeline, long-lived root  | 0.14      | 0.14       |

- Each read stays under 0.4 ms at both log sizes. The log scan of A took 2–19 s.
- At 10M events, the table has 1,877 MB, which is 55 % of the log.
