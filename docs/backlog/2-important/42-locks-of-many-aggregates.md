As an operator, I want the number of locks of an append to stay small when the number of
aggregates grows, so that appends do not stop with "out of shared memory".

Now `aggregates` has one partition for each aggregate, and a generic plan locks each of them. With
100 other aggregates and no large root, one idempotent probe holds 118 locks, and with 500 it
holds 518. The transaction in which a session makes its first generic plan holds 2,032 locks with
1,000 other aggregates. The lock table has about 6,400 places with the default settings and 100
connections (calculated). In a local test, 46 of 85 sessions with 1,009 locks each failed.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), "Result for the
  custom plans of the probe (2026-12-26)"
- **Started:** 2026-12-26
- **Next step:** Find each routine that reads `aggregates` with a generic plan, and count its locks
  with 100, 500 and 1,000 aggregates. Then compare a custom plan for these routines, a higher
  `max_locks_per_transaction`, and a documented limit for the number of aggregates.
- **Done when:** an RFC has the locks of each such routine and the selected solution, and a test
  with 1,000 aggregates and `max_connections` sessions that append at the same time has no error.
- **Estimate:**
  - Process time: unknown. The test does not exist yet.
    - `make check`: about 25 minutes (RFC 0072), 1 run.
  - AI work: 150k to 300k tokens.
