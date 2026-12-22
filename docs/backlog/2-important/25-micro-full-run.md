As the developer of this project, I want one full `make bench-micro` run with the method of
issue #8 and valid controls, so that each micro step has a result from the current code.

Now the steps measure only the current code (SOP 0006, "Scenarios"). The only run of the new
method, on 2026-12-15, ran 3 steps on the workstation at 0.5 CPU. Its controls of
`recovery_close_1` (0.96) and `recovery_close_10` (1.08) were not valid (RFC 0057, the note of
2026-12-15). No full run of all steps exists.

- **Source:** [RFC 0070](../../canon/rfc/0070-full-micro-run-on-reserved-cpus.md);
  [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md);
  [issue #8](https://github.com/superhero/eventlog/issues/8)
- **Started:** 2026-12-22
- **Next step:** Run entry 1 of "Order" in RFC 0070 on sds-01 with the CPUs reserved
  (SOP 0019), at the commit of its rules, then the next entries in cycles of at most 2 hours.
- **Done when:** a report of all steps exists with no environment problem, each control is
  valid or its step is run again, and an RFC records the result of each step.
- **Estimate:**
  - Process time: 8.5 to 13 hours serial, 29 runs one after the other, and at most 1 rerun
    for each step (the records of each step in RFC 0070, "Facts that set the method").
    - Adapter stage `micro`, one step for each run: 0.2 to 240 minutes for each step.
  - AI work: 300k to 500k tokens.

| Resource | Configured limit                   | Expected peak                   | Observed use |
| -------- | ---------------------------------- | ------------------------------- | ------------ |
| CPU      | `4,12`, no quota                   | 2 logical CPUs                  | unknown      |
| RAM      | 1 GiB for each database            | 1 GiB; the large steps reach it | unknown      |
| Storage  | none                               | unknown; `df` before and after  | unknown      |
| Time     | 125 minutes; 150 and 200 for three | 13 hours in all                 | unknown      |
| I/O      | none                               | unknown                         | unknown      |

- The run is in parts, one step for each adapter run (RFC 0070). Continue with the first entry
  of "Order" in RFC 0070 that has no line in its "Results". Cycles 1 and 2 (entries 1 to 22) are
  done; the next is entry 23, `roots`, with three reruns (RFC 0070, "Cycle 2").
