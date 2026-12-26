As an administrator, I want to sort the dead letters by each column without a slow read, and
see the handled dead letters of all groups in the order of their time, so that the list stays
usable when the handled dead letters grow.

Now RFC 0053 has the read time of each sort column. On the handled list, only the default
column with a group filter is below the upper limit. Issue #29 asks for a comparison of the
alternatives before the decision, with the history of all groups first. The step
`dead-letter-history` is built, and it has no run on sds-01 yet.

- **Source:** [RFC 0053](../../canon/rfc/0053-sortable-dead-letter-list.md), "Benchmark plan
  of stage 1"; [issue #29](https://github.com/superhero/eventlog/issues/29)
- **Next step:** Run the smoke of `dead-letter-history` on sds-01 (RFC 0053, S9). If its gate
  passes, start run a and run b with the same commit.
- **Done when:** RFC 0053 has the results of stage 1 from two valid runs of size 10, and for
  stages 2 and 3 the results or the reason that they are not necessary, and the developer
  decides open items 1, 3 and 4. Issue #29 changed this field on 2026-12-21.
- **Started:** 2026-12-26
- **Estimate:**
  - Process time: about 5.9 hours, and the runs that are unknown.
    - Smoke of `dead-letter-history` at size 1: about 65 minutes, 1 run (an estimate, RFC 0053).
    - Run a and run b at size 10: about 100 to 135 minutes each, 2 runs (an estimate, RFC
      0053).
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - S10 and stages 2 and 3: unknown.
  - AI work: 350k to 600k tokens.

| Resource | Configured limit                     | Expected peak  | Observed use |
| -------- | ------------------------------------ | -------------- | ------------ |
| CPU      | `4-6`, no quota                      | 3 logical CPUs | unknown      |
| RAM      | 1 GiB                                | 1 GiB          | unknown      |
| Storage  | none                                 | unknown        | unknown      |
| Time     | 110 minutes (smoke), 165 (runs a, b) | 135 minutes    | unknown      |
| I/O      | none                                 | unknown        | unknown      |

The runs use the CPU reservation of SOP 0019, with no other QA run on the host. With no active
CPU reservation, the agent stops and sets `Blocked by` (SOP 0020).
