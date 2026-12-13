As an operator, I want to know how long a due backlog takes to drain after downtime, so
that I can plan a restart.

Now the drain is measured (RFC 0035, "Result of the measured runs" and "Result of part A
after change 13"). The pacer job drains about 8 events each second for each free consumer.
The reads follow D²/(2k). From 10,000 due rows, the batch read also reads the work that is
not due yet. Cell 100000x10 has no valid result: the noise control was out of its limit in
both runs. The name of the group causes a bias of about 1 % in that check.

- **Source:**
  - [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** The developer accepts or rejects the measured runs (RFC 0035, "Method
  changes 3" and "Method changes 4"), decides on method change 14, reads the result, and
  decides if the design must change.
- **Done when:** RFC 0035 has the drain time for each size, with one and with many free
  consumers, the developer accepts the runs, and the developer decides if the design must
  change.
- **Estimate:** 3 hours.
  - 1 hour: read the result, and decide.
  - 2 hours: if the developer wants it, method change 14, its proof runs, cell 100000x10
    again, and the record.
