As the developer of this project, I want the full `make bench PROFILE=history` run on the
current structure, so that the queue designs are measured at 10,000,000 rows of history.
The developer chose to wait with this run.

Now the history workloads with 10,000,000 rows did not run after RFC 0023. The last results
at this size are from RFC 0021, on an older structure.

- **Source:**
  - [RFC 0021](../../canon/rfc/0021-queue-history.md)
  - [RFC 0023](../../canon/rfc/0023-assigning-waiting-work.md)
  - [SOP 0006](../../canon/sop/0006-running-a-benchmark.md)
- **Next step:** Ask the developer when the run can start.
- **Done when:** RFC 0023 records the results of each history workload at 10,000,000 rows,
  with a verdict against the limits set before the run.
- **Estimate:** 10 hours.
  - 1 hour: set the limits of the run (SOP 0006).
  - 8 hours: run `make bench PROFILE=history`, alone on the machine. One run takes hours.
  - 1 hour: compare with RFC 0021 and RFC 0023, and record the results.
- **Approval:** needed, because the developer chose to wait.

At 10,000,000 rows, the database has about 5.8 GB, with 1 GiB of memory (RFC 0021). Stop the
demo processes in `.agents/demo` before the run.
