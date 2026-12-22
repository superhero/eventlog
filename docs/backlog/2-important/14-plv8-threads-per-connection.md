As an operator, I want to know how many threads and how much memory plv8 adds to each
connection, so that I can size the instance and `max_connections`.

Now each server process that runs plv8 starts one V8 worker thread for each CPU of the host:
16 threads on a host with 16 CPUs. The capacity benchmark had a limit of 128 processes, and
plv8 stopped with `Check failed: Start()` and signal 6 at about 8 connections (2026-12-11).
The limit is now 4096. A large RDS instance with many connections can have thousands of
threads.

- **Source:** [RFC 0068](../../canon/rfc/0068-plv8-threads-and-memory-for-each-connection.md);
  `qa/capacity.js`, the PID limit of the database container.
- **Started:** 2026-12-22
- **Next step:** Run `make bench-micro STEP=plv8-threads MAX_CONNECTIONS=130` on the
  workstation, then the same step on sds-01 through the adapter.
- **Done when:** the handbook prerequisites give the threads and the memory for each
  connection, and a decision records if the system must limit them.
- **Estimate:**
  - Process time: about 30 minutes, and 3 runs that are unknown.
    - `make format` 71 s, `make lint` 145 s and `make check` about 10 minutes (RFC 0064), 2
      rounds.
    - `make bench-micro STEP=plv8-threads` on the workstation: unknown, a pilot and 1 run.
    - Adapter `images` and `micro plv8-threads` on sds-01: unknown, 1 run each.
  - AI work: 250k to 450k tokens.

| Resource | Configured limit             | Expected peak                      | Observed use |
| -------- | ---------------------------- | ---------------------------------- | ------------ |
| CPU      | 0.5 CPU, no CPU list         | the quota                          | unknown      |
| RAM      | 2 GiB; 100 connections by R5 | at most half of the limit (R5)     | unknown      |
| Storage  | none                         | below 1 GiB, no seed               | unknown      |
| Time     | adapter timeout 125 minutes  | below 10 minutes for each run      | unknown      |
| I/O      | none                         | unknown                            | unknown      |
| PIDs     | 4096                         | about 1,700 (100 x 16 tasks, more) | unknown      |
