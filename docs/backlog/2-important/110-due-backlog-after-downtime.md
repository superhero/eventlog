As an operator, I want to know how long a due backlog takes to drain after downtime, so
that I can plan a restart.

Now a drain of D passed due rows costs about D²/(2k) row reads, for k choices in each
step. With one free consumer, the batch gains nothing. No benchmark measured a drain.

- **Source:**
  - [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** Run the smoke of `make bench-micro STEP=due-drain` on sds-01, then parts A
  and B (RFC 0035, "Drain of a due backlog").
- **Done when:** RFC 0035 has the drain time for each size, with one and with many free
  consumers, and the developer decides if the design must change.
- **Estimate:** 1 day.
  - 6 hours: run the smoke and parts A and B, and rerun the cells that are not valid.
  - 2 hours: record the results in RFC 0035 and RFC 0036 (OL4).
