As the developer of this project, I want the benchmark adapter to run the `make` targets, so
that each run follows ADR A04 and each RFC can give a `make` command.

Now the adapter (`.agents/qa/worker.js`, machine-local and git-ignored) runs the npm scripts,
not the targets. RFC 0035, 0036, 0053, 0056, 0057 and 0058 give adapter commands (difference
D2).

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), D2, M9 and "The
  adapter stays local"
- **Next step:** Ask the developer to answer M9.
- **Done when:** the adapter calls `make`, RFC 0061 records M9 and closes D2, and each RFC that
  gives an adapter command adds the `make` command of the same run. The recorded commands stay.
- **Estimate:**
  - Process time: about 5 minutes.
    - `make bench-micro STEP=validation` through the adapter: about 1 minute (`make help`),
      1 run.
    - `make lint`: about 145 s (RFC 0064), 1 run.
  - AI work: 40k to 80k tokens.
