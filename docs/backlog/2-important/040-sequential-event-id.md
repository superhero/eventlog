As the developer of this project, I want numbers on a `BIGINT` event ID from a sequence,
so that I can decide to make the event order independent of the server clock.

Now step 1 of RFC 0056 has its result: an append with a `BIGINT` key is equally fit as now.
Step 2 is not complete. Of its 16 read times, 8 have no valid control. The sizes of the log
and the queues are 0 in the reports, because of a defect in the size query.

- **Source:** [RFC 0056](../../canon/rfc/0056-sequential-event-id.md)
- **Next step:** Run the proof of run c of step 2 on sds-01 ("Method of run c of step 2").
- **Done when:** RFC 0056 has the size of each table at 1 and 10 million events and the
  result of run c for each read, and the developer has the numbers before the build. Step 3
  runs on the build branch.
- **Estimate:** 6 hours.
  - 1 hour: the proof run with 1 million events.
  - 3 hours: run c on sds-01.
  - 2 hours: record the results in RFC 0056, and give the numbers to the developer.
