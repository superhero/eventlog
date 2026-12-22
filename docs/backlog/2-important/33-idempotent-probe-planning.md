As the developer of this project, I want the probe of an idempotent append to use one plan,
so that an idempotent append does not pay a new planning in each call.

Now the trigger `contract_validate_trigger` calls `aggregate_root_event_id`, and the plan
cache of a session can plan this query again in each call. On sds-01 on 2026-12-22, a hit
took 107 µs with the cached plan, 268 µs with a new plan in each call after `VACUUM ANALYZE`,
and 135 µs with a generic plan (RFC 0057, "Result of the idempotent hit ratio"). The misses
changed too: a miss on a new root from 222 to 305 µs (1.12 to 1.55 of a plain append), and a
miss on a root of 15 events from 233 to 323 µs. The planning time also grows with dead entries
at the end of `log_pkey`.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), "Result of
  the idempotent hit ratio (2026-12-22)"
- **Next step:** Run `make bench-micro STEP=idempotent CPUSET=4,12 CGROUP_PARENT=bench.slice`
  on sds-01 with the CPUs reserved, at a commit with the scalar subquery of the probe, after
  the full micro run.
- **Started:** 2026-12-22
- **Done when:** RFC 0057 records the decision, and if a change is built, a run of the step
  `idempotent` on reserved CPUs with a valid control shows the hit with no step in its rounds.
- **Estimate:**
  - Process time: about 30 minutes, and runs that are unknown.
    - `make bench-micro STEP=idempotent` on sds-01: 3.7 minutes (2026-12-22), 2 runs.
    - `make check`: about 12 minutes (2026-12-22), 2 runs.
  - AI work: 150k to 300k tokens.

| Resource | Configured limit | Expected peak | Observed use |
| -------- | ---------------- | ------------- | ------------ |
| CPU      | `4,12`, no quota | 1 logical CPU | unknown      |
| RAM      | 1 GiB            | 0.63 GiB      | unknown      |
| Storage  | none             | below 1 GiB   | unknown      |
| Time     | 45 minutes       | 4 minutes     | unknown      |
| I/O      | none             | unknown       | unknown      |

- The probe reads the event name with a scalar subquery (RFC 0057, "Plan of the idempotent
  probe"). A run on the workstation showed no step in 40 rounds, with a control that is not
  valid.
- With the default `plan_cache_mode` and a root of 60,000 events in another aggregate, the new
  probe kept custom plans (a generic cost of 1,663, against 108 for the custom plan). Thus the
  function can be planned again in each call. With no large root, it changed to generic plans
  after 5 calls. The result is correct and the execution is fast. Source: the review of
  ecae3c4, with prepared statements of the two bodies on the development database, 10 calls
  each, and 2,000 roots of 10 events in the aggregate of the probe. Not measured through the
  function, and no timing.
- Decision point: accept a new plan in each call, or measure
  `SET plan_cache_mode = force_generic_plan` on the function with a large root in another
  aggregate.
