# RFC 0074: Locks of many aggregates

2026-12-26 · Claude Code, not reviewed by the developer · Outcome: limits set. The build and the
runs that they judge are open

## Job

Backlog item `locks-of-many-aggregates`,
[issue #27](https://github.com/superhero/eventlog/issues/27). `aggregates` has one partition for
each aggregate (RFC 0055). A generic plan locks each partition (RFC 0057, "Result for the custom
plans of the probe"). Find each routine with this problem, prove or disprove the failure, and
select a solution.

## Method of the counts

A disposable database on the workstation: PostgreSQL 18.6, the defaults `max_connections` = 100 and
`max_locks_per_transaction` = 64, 4 CPUs, 5 GiB. The aggregates come from real registrations. The jobs
of pg_cron are paused, and their routines are called directly.

- Each routine and each catalog read of the SDK runs 12 times in a new session, each call in its own
  transaction. Before the end of each transaction, the session counts its relation locks in
  `pg_locks`. A lock stays until the end of the transaction, so the count includes the planning.
- Each routine runs with `plan_cache_mode` `auto` (the default), `force_generic_plan` and
  `force_custom_plan`.
- The storm: 100 sessions, all connections of the server, append 12 idempotent events each at the
  same time. Each session has its own aggregate, because the lock of an aggregate puts the appends of
  one aggregate in a sequence.

The load of the host changes the times. It does not change the counts.

## Limits, set before the build and the runs that they judge

The counts and the storm of the present code came first. They show the problem, and judge no
solution. No limit changes after a run.

| ID  | Rule                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | The storm with 1,000 aggregates and the default parameters has no error in 3 of 3 runs, with one transaction for each append, and with all appends of a session in one transaction                |
| L2  | Each routine and each catalog read holds locks on at most 8 relations of the schema `aggregate_partitions` in each of its first 12 calls, with 100, 500 and 1,000 aggregates                      |
| L3  | The results of the routines do not change: the present tests pass                                                                                                                                 |
| C1  | Each probe costs at most 150 µs more than the best design of RFC 0057. This is P7 of that RFC                                                                                                     |
| C2  | An idempotent append that is skipped costs at most 1.05 of the present code where the present code already uses custom plans                                                                      |
| C3  | `aggregate_read_roots` and `aggregate_read_events` cost at most 1 ms more for a default page (25 roots) and for a root of 10 events, and at most 1.10 of the present code for 1,000 rows (median) |

- L1 and L2 are necessary. A solution that fails one of them does not solve the problem.
- C1 and C2 use the run `probe-plan-2026-12-26` on reserved CPUs. Its design `set_only` has the cost
  of a `SET` clause, and the cells with a large root have custom plans. Together they are the design
  "custom plans with a `SET` clause".
- C3 uses the workstation, with the designs in alternating order. It is an indication.
