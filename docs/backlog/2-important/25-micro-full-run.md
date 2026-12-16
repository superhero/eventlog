As the developer of this project, I want one full `make bench-micro` run with the method of
issue #8 and valid controls, so that each micro step has a result from the current code.

Now the steps measure only the current code (SOP 0006, "Scenarios"). The only run of the new
method, on 2026-12-15, ran 3 steps on the workstation at 0.5 CPU. Its controls of
`recovery_close_1` (0.96) and `recovery_close_10` (1.08) were not valid (RFC 0057, the note of
2026-12-15). No full run of all steps exists.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md);
  [issue #8](https://github.com/superhero/eventlog/issues/8)
- **Next step:** Run `make bench-micro CPUSET=4,12 CGROUP_PARENT=bench.slice` on sds-01 with
  the CPUs reserved (SOP 0019), and record the runtime of each step.
- **Done when:** a report of all steps exists with no environment problem, each control is
  valid or its step is run again, and an RFC records the result of each step.
- **Estimate:**
  - Process time: unknown. No full run has a record.
    - `make bench-micro`: unknown, 1 run, and 1 run for each step with a control that is
      not valid.
  - AI work: 100k to 200k tokens.

| Resource | Configured limit | Expected peak  | Observed use |
| -------- | ---------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota | 2 logical CPUs | unknown      |
| RAM      | 1 GiB            | 1 GiB          | unknown      |
| Storage  | none             | unknown        | unknown      |
| Time     | none             | unknown        | unknown      |
| I/O      | none             | unknown        | unknown      |
