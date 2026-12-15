As the developer of this project, I want `make bench` and `make bench-latency` to run on
reserved CPUs, so that a capacity or latency result has a known environment.

Now only `make bench-micro` has `CPUSET` and `CGROUP_PARENT`. The database of the other two
targets has a CPU quota of 0.5 and the health check of the container library, which uses
about 12 % of one core. `make bench-latency` also permits swap. The capacity references
are from the earlier host.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "What stays open"
- **Blocks:**
  - `cpu-and-ram-profiles`
- **Approval:** the developer answers question M8 of RFC 0061, the size of the database.
- **Next step:** Use `qa/database-container.js` in `qa/capacity.js` and `qa/latency.js`.
- **Done when:** a smoke of each target passes with no health check, no swap and the CPU
  list in effect, and a new capacity reference of main exists.
- **Estimate:** 2 days.
  - 4 hours: the two harness files, the Makefile, the feature rows, and the runner of the
    adapter as a plain container.
  - 2 hours: one smoke of each target on sds-01, with a reservation.
  - 8 hours: the capacity reference of main, and the record.
