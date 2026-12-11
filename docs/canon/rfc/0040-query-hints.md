# RFC 0040: Query hints with pg_hint_plan

2026-11-28 · Developer and Claude Code · Outcome: open, not measured

Follows RFC 0033.

## Problem

- Core PostgreSQL has no query hints. RFC 0033 gets the right index from the query shape:
  a range on the filter column, and `SET enable_sort = off` on each list, so that only the
  matching index gives the order without a Sort.
- The shape works and is measured, but it hides the intent. A reader must know the planner
  rules of PostgreSQL 18 to see why the query is written that way.
- `pg_hint_plan` names the plan in a comment, for example
  `/*+ IndexScan(q consumer_queues_ongoing_subject) */`. Amazon RDS supports it (ADR A02).

## Open questions

1. Does `pg_hint_plan` apply a hint to a dynamic `EXECUTE` query in PL/pgSQL, as the lists
   use? And to a query in a function called from a trigger?
2. Must it be in `shared_preload_libraries`, or is `LOAD` in the session enough? On RDS,
   the parameter group sets the preload list, and a change needs a restart.
3. When a hint names an index that is renamed or dropped, PostgreSQL ignores the hint
   without an error. How do we detect that? A pgTAP plan test for each hinted query?
4. Does the hint table (`hint_plan.hints`) fit a replay of the structure (ADR B02), or
   must hints stay in the query text?
5. Can a hint replace the range filter and `enable_sort = off`, or only add to them?
6. Who may change hints? A hint table is a way to change plans outside the lineage
   (ADR C01, C02).

## Measurements to do

Set the limits before each run (SOP 0006). Use the same workloads as RFC 0033: the eight
quiet read workloads, the capacity write workloads, and `make bench-micro`.

1. **Cost of the extension alone, with no hint used.** The planner hook runs for each
   query, also when a query has no hint.
   - Microbenchmark: a lifecycle step and a plain append, with and without the extension
     loaded, in alternating rounds.
   - Capacity: append and lifecycle workloads, A-B-A.
   - Planning time of a list call, with and without the extension.
2. **Gain from a hint.** For each list filter, compare three designs:
   - the RFC 0033 query shape, without a hint;
   - a plain query (equalities, sorting on) with a hint;
   - the RFC 0033 query shape with a hint.
   Compare buffers, rows removed, the median time of one read alone, and planning time.
   Cover the cases of RFC 0033: quiet and busy subject, group and consumer, alone and
   together, at 100,000 and 1,000,000 rows.
3. **A hint where the planner already picks the same plan.** Does a hint cost or save
   planning time? If it saves time, is it worth a hint on every query, also on the write
   path? Measure the assignment and confirmation queries as well as the lists.
4. **A hint that cannot apply** (a dropped or renamed index): the plan and the time that
   follow, and whether any log or setting shows it (`pg_hint_plan.debug_print`,
   `pg_hint_plan.message_level`).
5. **Generic plans.** A prepared statement switches to a generic plan after five runs.
   Does a hint keep the plan stable there? Compare with `plan_cache_mode`.
6. **The writer roles.** ADR C02 says that the caller's session must not change a writer
   entry point. Check that a session setting of `pg_hint_plan` (for example
   `pg_hint_plan.enable_hint = off`) cannot change the plan of a writer function. If it
   can, the function must pin it with a `SET` clause.

## To do

- Add the extension to the image, as SOP 0008 says, and a make target to turn it on.
- Answer the open questions, then run the measurements.
- Record the result here, and write an ADR if the extension is accepted.
