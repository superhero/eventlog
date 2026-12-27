# RFC 0040: Query hints with pg_hint_plan

2026-11-28 · Developer and Claude Code · Outcome: open. The questions have an answer from
runs of 2026-12-27, and nothing is measured. The proposal is to stop before the measurements. The
developer decides

Follows RFC 0033.

## Problem

- Core PostgreSQL has no query hints. RFC 0033 gets the right index from the query shape:
  a range on the filter column, and `SET enable_sort = off` on each list, so that only the
  matching index gives the order without a Sort.
- The shape works and is measured, but it hides the intent. A reader must know the planner
  rules of PostgreSQL 18 to see why the query is written that way.
- `pg_hint_plan` names the plan in a comment, for example
  `/*+ IndexScan(q consumer_queues_ongoing_subject) */`. Amazon RDS supports it (ADR A02).

## Conclusion (2026-12-27, Claude Code, not reviewed by the developer)

**`pg_hint_plan` is unfit for this project in its present form, and the measurements cannot change
that.** The proposal is to stop here. The reasons, in the order of their weight:

1. **It breaks ADR C02 when it is only loaded.** A hint comment in a statement of a caller changes
   the plans inside a `SECURITY DEFINER` routine that has no hint. Version 1.8.1 has the same
   fault (answer 6).
2. **A login with no rights can stop the server** in version 1.8.0, the version of RDS for
   PostgreSQL 18.6. Version 1.8.1 does not have this fault.
3. **A wrong hint is silent.** With a renamed or dropped index, the query loses its plan with no
   message. The query shape of RFC 0033 keeps the right index after a rename.
4. **It gives no better plan.** The query shape and the hint read the same index and the same
   number of buffers.
5. **It does not remove the partition locks** of RFC 0074.

The gain that stays is a clearer intent in the query text. A comment that explains the query shape
gives that too, with no extension (ADR A08).

## Build

- `make images-hint-plan` builds the image `eventlog-qa-hint-plan:<version>` from
  `qa/Dockerfile.hint-plan`: the QA image, with the extension built and preloaded.
- `make check-hint-plan` runs `qa/hint-plan.js`. It proves each answer below against the real
  lineage in disposable containers, and fails when an answer changes. `make check` does not run it.
- To use the extension in another QA target, set `QA_POSTGRES_IMAGE=eventlog-qa-hint-plan:1.8.0`.

| Decision                                                  | Reason                                                                                                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Dockerfile of its own, not a target                     | The extension cannot enter the production image or the QA image. Also, `Dockerfile` is in the key of the benchmark seeds, so a new target there makes all seeds again |
| Version 1.8.0, and 1.8.1 with a variable                  | RDS has 1.8.0 for PostgreSQL 18.0 to 18.6, and 1.8.1 for 18.7                                                                                                         |
| Built from source with the headers of 18.6, as pg_cron is | The extension has a copy of planner code of PostgreSQL, so its headers must match the server                                                                          |

On RDS, `shared_preload_libraries` is a static parameter: a change needs a restart. The list of its
supported values includes `pg_hint_plan`. This comes from the public RDS documentation, not from a
run on RDS.

## Questions and answers

Each answer comes from `make check-hint-plan` on PostgreSQL 18.6, with 1.8.0 and 1.8.1. The versions
differ only in the stop of the server. The database has 100,000 queue rows. One quiet aggregate has
half of the history and 10 unfinished rows.

### 1. Does a hint apply to a dynamic `EXECUTE`, and in a function that a trigger calls?

**Yes, both.**

- `consumer_queue_read_ongoing`, with a hint in the text of its `EXECUTE`, reads the hinted index.
- `on_event_progressed`, with `/*+ SeqScan(q) */`, reads the queue with a Seq Scan, against its own
  `SET enable_seqscan = off`.
- The hint must come after the word `SELECT`. PL/pgSQL removes a comment before the first word of a
  static statement, and the hint is then lost with no message.

### 2. Is `LOAD` enough, or must it be in `shared_preload_libraries`?

**It must be in `shared_preload_libraries`.** `LOAD` works, but only for the session of a superuser.
Another login gets SQLSTATE 42501 for `LOAD` and for `session_preload_libraries`. A comment hint
does not need `CREATE EXTENSION`: only the hint table does.

### 3. How do we detect a hint to a renamed or dropped index?

**Only with a test.** By default there is no message, also not with `client_min_messages = debug1`.

| Index   | The plan that follows                                            |
| ------- | ---------------------------------------------------------------- |
| Renamed | The renamed index, because the planner selected it, not the hint |
| Dropped | The time index, which reads and removes the rows of the others   |

`pg_hint_plan.debug_print = on` shows the hint under `not used hint`. It writes a record for each
hinted planning, so it is for a test and not for production. Each hinted query then needs a pgTAP
plan test, or a check that fails on `not used hint`.

### 4. Does the hint table fit the replay of ADR B02?

**No. Hints must stay in the query text.**

- A row of `hint_plan.hints` changed the plan of a list with no event in the log.
- The table finds a statement by its query ID, and the ID contains the OIDs of the functions. The
  same function made again gives another ID, so a row does not fit a database that a replay makes.
- A structure event cannot fill the table: `owner_log` gets `permission denied for table hints`.
- The replay check of the structure does not compare the schema `hint_plan`, so it does not show the
  difference. This comes from its code, not from a run.

### 5. Can a hint replace the range filter and `enable_sort = off`?

**Yes, while the index name is right.** Buffers of one list call, with the same index for the shape
and the hint:

| Filter              | RFC 0033 shape | Plain query | Plain query, hint | Shape and hint |
| ------------------- | -------------- | ----------- | ----------------- | -------------- |
| Aggregate           | 3              | 286         | 3                 | 3              |
| Group               | 3              | 286         | 3                 | 3              |
| Aggregate and group | 3              | 286         | 3                 | 3              |
| Group and consumer  | 3              | 286         | 3                 | 3              |

A hint to the wrong index also wins over the shape: it brings back the time index and a Sort.

### 6. Who can change hints, or switch them off?

**Each session can, also for a `SECURITY DEFINER` routine.** All parameters `pg_hint_plan.*` have
the context `user`.

| Action of a caller                             | No `SET` clause     | `enable_hint = on`    | `enable_hint = off`      |
| ---------------------------------------------- | ------------------- | --------------------- | ------------------------ |
| `SET pg_hint_plan.enable_hint = off`           | Removes the hint    | No effect             | The routine has no hints |
| A hint comment in a statement of the caller    | Changes the routine | Changes the routine   | No effect                |
| `debug_print = on` and `message_level = error` | Not run             | The hinted call fails | Not run                  |

- **A reader:** `/*+ SeqScan(a) */` before `SELECT ... FROM aggregate_read_roots ('quiet')` gives
  Seq Scans inside the routine.
- **A writer:** a hinted `SELECT 1`, then an idempotent append with `log_insert_with_retry`, gives a
  Seq Scan of the log or the projection in the probe. The append itself has no comment. A caller can
  thus make a write slow while the write holds its locks.
- **The cause:** the extension keeps the last hint of the session. A cached statement of PL/pgSQL is
  planned again with no new parse, so the last hint applies to it.
- **Inside the lineage too:** the hint of one statement applies to the next statement with the same
  alias, from the second call on. Most statements of the queue use the alias `q`.
- **The only full defense** is `SET pg_hint_plan.enable_hint = off` on each routine that caches a
  plan. Those routines then cannot use hints.
- **The stop of the server in 1.8.0:** `debug_print = on`, `message_level = error` and one hinted
  `SELECT`. The next statements end with signal 11, and all sessions end
  ([upstream issue 240](https://github.com/ossc-db/pg_hint_plan/issues/240)).

### 7. Can a hint pin a generic plan, and what does it do with the locks of RFC 0074?

- **The shape: yes.** On a table that was analyzed while empty (RFC 0073), the generic plan is a Seq
  Scan with no hint, and an Index Scan with a hint.
- **The choice of generic or custom: no.** `Set(plan_cache_mode force_custom_plan)` in a hint has no
  effect.
- **The locks: no change.** Read locks on `aggregate_partitions`, with 300 more aggregates:

| `plan_cache_mode`    | No hint | Hint |
| -------------------- | ------- | ---- |
| `force_custom_plan`  | 2       | 2    |
| `auto`, 6 calls      | 614     | 614  |
| `force_generic_plan` | 307     | 308  |

The `SET plan_cache_mode` clause of RFC 0074 stays necessary.

## Measurements, only if the developer continues

**Gate, before any measurement:** a version of the extension passes both rules.

1. In `make check-hint-plan HINT_PLAN_VERSION=<version>`, the assertions 6a and 6d fail because the
   leak is gone, and 6e shows no stop of the server. No version does this now.
2. RDS offers that version for the PostgreSQL version of the project.

The first plan had six measurements. The functional runs answer three of them: a hint that cannot
apply (answer 3), generic plans (7) and the writer roles (6). The capacity runs are removed, because
RFC 0033 showed that the step decides and that the throughput follows the CPU. Two cells stay.

### Method

One new step, `hint-cost`, for `make bench-micro`. **It does not exist yet.** All designs use one
server. The step starts the image with a preload list without the extension. The session of the
design `loaded` uses `LOAD` as the superuser. Thus the server, the data, the cache and the DDL are
the same for each design.

| Cell | Work                                                                                                   | Designs                                                              |
| ---- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| M1   | A plain append, a queue lifecycle, one list call; no hints                                             | `none`, `control`, `loaded`                                          |
| M2   | One list call for each filter of answer 5, at 100,000 and 1,000,000 rows; total time and planning time | `shape`, `control`, `hinted`, `both` (all with the extension loaded) |

- `control` is a second session with the same setup as the first design.
- The order is balanced, with whole sets of orders: 96 rounds. A round has at least 0.3 s of work.
- An extra group comes last in each index, so no design reads the end of an index.
- The jobs and the watcher are paused. Autovacuum is off on the tables of the step, and each round
  starts after a `VACUUM` that is not timed.
- The CPUs are reserved (RFC 0061). A run on a workstation is only an indication.

### Limits

These limits are set before any run, and do not change after one.

| ID  | Rule                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | Valid: the median ratio of the control is from 0.98 to 1.02, and the 95 % interval of that median is not wider than this range (RFC 0071) |
| V2  | Valid: each design of M2 reads the same rows, the same index and the same buffers                                                         |
| V3  | Valid: no environment problem in the report (RFC 0061)                                                                                    |
| L1  | M1, each kind of work: the median ratio is at most 1.05, and its p75 at most 1.10 (RFC 0033)                                              |
| L2  | M2, each filter and size: the median ratio of `hinted` to `shape` is at most 1.05                                                         |

A cell that is not valid gives no result. It can run again one time, with the same limits.

### Commands and times

| Order | Command                                                                                                             | Time                                      |
| ----- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 1     | `make images-hint-plan HINT_PLAN_VERSION=<version>`                                                                 | A few minutes                             |
| 2     | `make check-hint-plan HINT_PLAN_VERSION=<version>` (the gate)                                                       | 35 s, measured                            |
| 3     | `make bench-micro STEP=hint-cost QA_POSTGRES_IMAGE=<image> CPUSET=<cpus> CGROUP_PARENT=bench.slice OUTPUT=<report>` | 25 to 40 minutes: M1 5 to 10, M2 20 to 30 |
| 4     | Command 3 again, with another report                                                                                | The same                                  |

The times of commands 3 and 4 are calculated from the rounds, not measured. They do not include the
seed of 1,000,000 rows, which is unknown. The timeout of one run is 90 minutes. For the reserved
host, use the runner of SOP 0019. It must first get the image and `QA_POSTGRES_IMAGE`.

### What each result decides

| Result                        | Decision                                                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| The gate fails                | Reject, or wait for a new version. No measurement                                                                                        |
| M1 fails L1                   | Reject: each query pays for the extension. M2 does not run                                                                               |
| M1 passes, M2 fails L2        | Reject: the shape is faster                                                                                                              |
| M1 passes, M2 passes          | No technical gain. The developer decides if the clearer text is worth one more extension (ADR A08) and a plan test for each hinted query |
| A cell is not valid two times | No decision from that cell. Correct the method first                                                                                     |

## Not verified

- The cause of the leak comes from the runs and from the source of the extension. No corrected build
  was made to confirm it.
- Nothing ran on RDS. The version and the parameter facts come from its public documentation.
- No time or cost is measured. The buffers and the locks are counts.
- The hint table was not part of a full replay of a database.
- 1.8.0 can also hang on a string with more than one statement
  ([upstream issue 227](https://github.com/ossc-db/pg_hint_plan/issues/227)). This was not run.
- One search of the upstream issues, with the word `plpgsql`, found no open report of the leak. No
  report was made.

## To do

- The developer decides: reject, wait for an upstream version, or continue in spite of the faults.
- If it is rejected: remove `qa/Dockerfile.hint-plan`, `qa/hint-plan.js` and their two targets, or
  keep them to test a later version.
- If it is accepted: write an ADR, and follow SOP 0008 for the production image.
