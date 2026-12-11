As an operator, I want each validation to run without a crash of the server process, so that
one append can never stop all connections.

Now a server process stops with signal 11 (segmentation fault) in `SELECT qa_micro_measure ()`
of `make bench-micro STEP=validation`. PostgreSQL then ends all connections and restarts.
The benchmark scenario of `make check-make-deep` fails because of the crash.

- **Source:** [RFC 0059](../../canon/rfc/0059-make-target-tests.md)
- **Next step:** Find the call in `qa_micro_measure ()` that crashes the process.
- **Done when:** `make bench-micro STEP=validation` runs to the end, and `make check-make-deep`
  passes all 4 scenarios.
- **Estimate:** 4 hours.
  - 1 hour: run each pair of steps of `qa_micro_measure ()` alone, until one crashes. One run
    takes about 5 minutes.
  - 2 hours: find the cause in the crashing call, and make a fix.
  - 1 hour: run `make check` and `make check-make-deep` with the fix, and record the result.
- **Blocks:**
  - config-benchmarks
  - check-deep-after-merge

The crash also occurs on the commit of RFC 0057. `make check` passes.
`make bench-micro STEP=watcher-idle` runs to the end.
