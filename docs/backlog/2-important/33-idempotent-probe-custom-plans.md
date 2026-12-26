As the developer of this project, I want a decision on the custom plans of the idempotent
probe, and a check that the steps before `schedule-skip` do not slow it, so that an idempotent
append keeps a known cost with a large root in any aggregate.

Now the probe reads the event name with a scalar subquery. With a root of 60,000 events in
another aggregate and the default `plan_cache_mode`, the function keeps custom plans, so it is
planned again in each call. A forced generic plan locks the partition of each aggregate in each
transaction. No valid run compares the two. No run did `validation`, `closed-check`,
`live-waiting` and `schedule-skip` in one database with the fix.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), "Method for the
  custom plans of the probe (2026-12-26)"
- **Started:** 2026-12-26
- **Next step:** Do the three runs of that section on sds-01. Its limits give the decision.
- **Done when:** RFC 0057 records the decision of the developer, and if a measurement is
  decided, its result. A run of the steps `validation`, `closed-check`, `live-waiting` and
  `schedule-skip` of `make bench-micro`, in one database at a commit with the fix, passes, and
  RFC 0057 records its runtimes.
- **Estimate:**
  - Process time: about 55 minutes on sds-01, an estimate.
    - `idempotent-probe-plan` with `SIZES=0`: about 7 minutes, 1 run.
    - `idempotent-probe-plan`: about 25 to 40 minutes, 1 run. Calculated from the number of calls.
    - `validation,closed-check,live-waiting,schedule-skip`: about 10 minutes, 1 run. The sum of the
      times of each step alone (RFC 0070).
  - AI work: 100k to 200k tokens.

| Resource | Configured limit   | Expected peak | Observed use |
| -------- | ------------------ | ------------- | ------------ |
| CPU      | one pair, no quota | 1 logical CPU | unknown      |
| RAM      | 1 GiB              | 1 GiB         | unknown      |
| Storage  | none               | below 1 GiB   | unknown      |
| Time     | 125 minutes        | unknown       | unknown      |
| I/O      | none               | unknown       | unknown      |
