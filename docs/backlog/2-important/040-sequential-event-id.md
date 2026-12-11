As the developer of this project, I want numbers on a `BIGINT` event ID from a sequence,
so that I can decide to make the event order independent of the server clock.

Now the event ID is a UUIDv7. Its order depends on the server clock, and it is 16 bytes in
each key. The developer answered the questions of RFC 0056 (2026-12-11). The steps
`event-id` and `event-id-reads` exist, but no benchmark ran.

- **Source:** [RFC 0056](../../canon/rfc/0056-sequential-event-id.md)
- **Next step:** Run `event-id` and `event-id-reads` on sds-01, two runs of each (RFC 0056,
  "Limits").
- **Done when:** RFC 0056 has the results of steps 1 and 2, and the developer has the
  numbers before the build. Step 3 runs on the build branch.
- **Estimate:** 8 hours.
  - 6 hours: run `event-id` (about 45 minutes) and `event-id-reads` (about 2 hours) two
    times each.
  - 2 hours: record the results in RFC 0056.
