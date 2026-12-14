As an operator, I want to know how many threads and how much memory plv8 adds to each
connection, so that I can size the instance and `max_connections`.

Now each server process that runs plv8 starts one V8 worker thread for each CPU of the host:
16 threads on a host with 16 CPUs. The capacity benchmark had a limit of 128 processes, and
plv8 stopped with `Check failed: Start()` and signal 6 at about 8 connections (2026-12-11).
The limit is now 4096. A large RDS instance with many connections can have thousands of
threads.

- **Source:** `qa/capacity.js`, the PID limit of the database container.
- **Next step:** Count the threads and the memory of one plv8 connection on 4 and 16 CPUs.
- **Done when:** the handbook prerequisites give the threads and the memory for each
  connection, and a decision records if the system must limit them.
- **Estimate:** 1 day.
  - 2 hours: measure the threads and the memory with 1, 10 and 100 connections.
  - 4 hours: find whether plv8 3.2.4 or a server parameter that RDS permits can limit the
    V8 thread pool.
  - 2 hours: record the result in the handbook and a decision.
