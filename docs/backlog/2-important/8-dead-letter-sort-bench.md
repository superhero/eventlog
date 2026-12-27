As an administrator, I want to sort the dead letters by each column without a slow read, and
see the handled dead letters of all groups in the order of their time, so that the list stays
usable when the handled dead letters grow.

Now the history of all groups in the order of the time is built, with its index (RFC 0053, "Built: the
history of all groups"). The other sort columns are not fast: on the handled list they sort all
handled rows, and `root` and `event` are above the limit when many dead letters are open.

- **Source:** [RFC 0053](../../canon/rfc/0053-sortable-dead-letter-list.md), "Benchmark plan
  of stage 1"; [issue #29](https://github.com/superhero/eventlog/issues/29)
- **Next step:** Set the method of stage 2 in RFC 0053: the sort by aggregate and group, with the queue
  ordered before the join with the log.
- **Done when:** RFC 0053 has for stages 2 and 3 the results or the reason that they are not
  necessary, and open item 4 has its decision. Issue #29 changed this field on 2026-12-21.
- **Started:** 2026-12-26
- **Estimate:**
  - Process time: unknown for the runs that remain.
    - Done: two smokes of 56 and 57 minutes, and runs a and b of 69 and 77 minutes, and 3 runs of S10
      of 11 minutes.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - Stages 2 and 3: unknown.
  - AI work: 350k to 600k tokens.

| Resource | Configured limit                     | Expected peak  | Observed use |
| -------- | ------------------------------------ | -------------- | ------------ |
| CPU      | `4-6`, no quota                      | 3 logical CPUs | unknown      |
| RAM      | 1 GiB                                | 1 GiB          | unknown      |
| Storage  | none                                 | unknown        | unknown      |
| Time     | 110 minutes (smoke), 165 (runs a, b) | 135 minutes    | 77 minutes   |
| I/O      | none                                 | unknown        | unknown      |

The runs use the CPU reservation of SOP 0019, with no other QA run on the host. With no active
CPU reservation, the agent stops and sets `Blocked by` (SOP 0020).
