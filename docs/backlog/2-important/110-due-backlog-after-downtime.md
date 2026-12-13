As an operator, I want to know how long a due backlog takes to drain after downtime, so
that I can plan a restart.

Now the drain is measured (RFC 0035, "Result of the measured runs" and "Result of part A
after change 13"). The pacer job drains about 8 events each second for each free consumer.
The reads follow D²/(2k). From 10,000 due rows, the batch read also reads the work that is
not due yet. Cell 100000x10 has no valid result: the noise control was out of its limit in
both runs. The name of the group causes a bias of about 1 % in that check. Method change
14 and a new run of that cell are rejected (developer, 2026-12-13), because RFC 0062
replaced the read.

- **Source:**
  - [RFC 0062](../../canon/rfc/0062-due-work-in-due-time-order.md)
  - [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** Run the benchmark of RFC 0062.
- **Done when:** the limits of RFC 0062 hold, and the developer accepts the result.
- **Estimate:** 2 hours.
  - 1 hour: the harness of the benchmark is built; one smoke and one run on reserved CPUs.
  - 1 hour: the record, and the review.
