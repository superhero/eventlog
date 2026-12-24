As the developer of this project, I want a decision on the custom plans of the idempotent
probe, and a check that the steps before `schedule-skip` do not slow it, so that an idempotent
append keeps a known cost with a large root in any aggregate.

Now the probe reads the event name with a scalar subquery. With a root of 60,000 events in
another aggregate and the default `plan_cache_mode`, the probe kept custom plans, so the
function can be planned again in each call. No run measured that state through the function.
No run did `validation`, `closed-check`, `live-waiting` and `schedule-skip` in one database
with the fix.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), "Plan of the
  idempotent probe (2026-12-22)"
- **Next step:** The developer decides: accept a new plan in each call (0.07 to 0.13 ms for
  each probe), or measure `SET plan_cache_mode = force_generic_plan` on the function with a
  large root in another aggregate.
- **Done when:** RFC 0057 records the decision of the developer, and if a measurement is
  decided, its result. A run of the steps `validation`, `closed-check`, `live-waiting` and
  `schedule-skip` of `make bench-micro`, in one database at a commit with the fix, passes, and
  RFC 0057 records its runtimes.
- **Estimate:**
  - Process time: about 30 minutes, and one run that is unknown.
    - `make bench-micro STEP=validation,closed-check,live-waiting,schedule-skip` on sds-01:
      unknown, 1 run. `schedule-skip` alone took 935 s at 0.5 CPU on the branch of RFC 0056.
    - `make lint`: about 145 s (RFC 0064), 2 runs.
  - AI work: 100k to 200k tokens.

| Resource | Configured limit   | Expected peak | Observed use |
| -------- | ------------------ | ------------- | ------------ |
| CPU      | one pair, no quota | 1 logical CPU | unknown      |
| RAM      | 1 GiB              | 1 GiB         | unknown      |
| Storage  | none               | below 1 GiB   | unknown      |
| Time     | 125 minutes        | unknown       | unknown      |
| I/O      | none               | unknown       | unknown      |
