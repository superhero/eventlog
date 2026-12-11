As an operator, I want to know the cost of the `aggregates` projection in whole writes, so
that the write cost of variant E is confirmed under load.

Now only the isolated cost is measured: the trigger adds 33 µs to a single append and
21 µs to an append in a batch of 100. Step 4 of the benchmark plan did not run.

- **Source:** [RFC 0055](../../canon/rfc/0055-roots-projection.md)
- **Next step:** Set the limits of the comparison in RFC 0055 before the run (SOP 0006).
- **Done when:** RFC 0055 records the CPU for each event with variant E against a build
  without the trigger, with an error margin and a verdict.
- **Estimate:** 10 hours.
  - 1 hour: make a build without the trigger, and set the limits.
  - 8 hours: run `make bench PROFILE=capacity` for each build, alone on the machine. One run
    takes hours.
  - 1 hour: compare the results, and record them in RFC 0055.

Stop the demo processes in `.agents/demo` before the run.
