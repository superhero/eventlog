As an operator, I want to know how long a due backlog takes to drain after downtime, so
that I can plan a restart.

Now the drain is measured (RFC 0035, "Result of the measured runs"). The pacer job drains
about 8 events each second for each free consumer. The reads follow D²/(2k). From 10,000
due rows, the batch read also reads the work that is not due yet. Cell 100000x10 is not
valid, because of a read of the harness.

- **Source:**
  - [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** The developer accepts or rejects the measured runs (RFC 0035, "Method
  changes 3"), reads the result, and decides if the design must change.
- **Done when:** RFC 0035 has the drain time for each size, with one and with many free
  consumers, the developer accepts the runs, and the developer decides if the design must
  change.
- **Estimate:** 3 hours.
  - 1 hour: read the result, and decide.
  - 2 hours: if the developer wants it, method change 13, one smoke, part A again (about
    70 minutes), and the record.
