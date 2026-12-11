As the developer of this project, I want numbers on a `BIGINT` event ID from a sequence,
so that I can decide to make the event order independent of the server clock.

Now the event ID is a UUIDv7. Its order depends on the server clock, and it is 16 bytes in
each key. RFC 0056 has three questions for the developer, and no benchmark ran.

- **Source:** [RFC 0056](../../canon/rfc/0056-sequential-event-id.md)
- **Next step:** The developer answers the three "Questions for the developer" of RFC 0056.
- **Done when:** RFC 0056 has the answers and the results of the three steps of its
  benchmark plan, and the developer has the numbers before the build.
- **Estimate:** 18 hours.
  - 0.5 hours: record the answers of the developer.
  - 4 hours: write the new `make bench-micro` step for the ID and the insert cost.
  - 4 hours: seed 10M events, and measure the reads and the sizes of both keys.
  - 8 hours: run `make bench PROFILE=capacity` for the chosen option and for now.
  - 1.5 hours: record the results in RFC 0056.
