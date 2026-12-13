As an operator, I want to know how long a due backlog takes to drain after downtime, so
that I can plan a restart.

Now the drain is measured (RFC 0035, "Result of the measured runs" and "Result of part A
after change 13"). The pacer job drains about 8 events each second for each free consumer.
RFC 0062 replaced the read: the reads for each step do not grow with D, and each of its 13
limits holds. With one consumer a small D² part remains (RFC 0062, "Result"). Cell 100000x10
of RFC 0035 has no valid result, and method change 14 is rejected (developer, 2026-12-13).

- **Source:**
  - [RFC 0062](../../canon/rfc/0062-due-work-in-due-time-order.md)
  - [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** The developer accepts the result of RFC 0062 ("Result"). Each limit holds.
- **Done when:** the limits of RFC 0062 hold, and the developer accepts the result.
- **Estimate:** 30 minutes.
  - 30 minutes: read the result, and accept it.
