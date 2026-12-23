As the developer of this project, I want to know the cause of the load of the Docker daemons
on sds-01, so that the other work on the host is known in each benchmark.

Now the two Docker daemons of sds-01 use about 1.5 cores, also with no benchmark container.
The load has a cycle of about 25 minutes, and the load gate can refuse a start for about 3
minutes in each cycle. Only a read of 30 s showed no `exec` start of the database container.
No read of a whole run proves that no health check runs.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), question 6, "What
  stays open" and M13
- **Next step:** Ask the developer to answer M13.
- **Done when:** RFC 0061 records the cause of the load, and one whole run with its read of the
  Docker `exec` events.
- **Estimate:**
  - Process time: about 1 hour, and the run.
    - The samples of the daemons: 2 cycles of about 25 minutes, 1 time.
    - `make bench-micro STEP=validation CPUSET=4,12 CGROUP_PARENT=bench.slice` with the read of
      the events: about 1 minute (`make help`), 1 run.
  - AI work: 60k to 120k tokens.

| Resource | Configured limit | Expected peak  | Observed use |
| -------- | ---------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota | 2 logical CPUs | unknown      |
| RAM      | 1 GiB            | 1 GiB          | unknown      |
| Storage  | none             | 1 GiB          | unknown      |
| Time     | none             | 1 minute       | unknown      |
| I/O      | none             | unknown        | unknown      |

The item `capacity-and-latency-on-reserved-cpus` (done) checked the health check in its smokes. This
item gives the proof for a whole run.
