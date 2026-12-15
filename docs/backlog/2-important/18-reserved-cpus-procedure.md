As the developer of this project, I want the method for benchmarks on reserved CPUs as a
procedure with limits, so that each run proves its environment.

Now one session used reserved CPUs (RFC 0061). The memory mark is true in 25 of 28 runs.
The start gate is the load of the host, which has peaks with idle CPUs. The record has no
frequency for the measured span. The procedure is only in RFC 0061.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "Session of
  2026-12-12: outcome"
- **Next step:** The developer answers questions M12 and M20 of RFC 0061.
- **Done when:** the benchmark procedure is an SOP (SOP 0006, or a new number) in the repository,
  the memory mark and the start gate have a rule that is set before a run, and ADR A09 names the
  environment record.
- **Estimate:** 2 days.
  - 4 hours: the rule of the memory mark, the start gate from the busy share, and tests.
  - 4 hours: the SOP and the change of ADR A09.
  - 8 hours: the runs that show which change gives the gain, and the record.
