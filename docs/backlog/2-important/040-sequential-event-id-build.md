As the developer of this project, I want the event ID as a `BIGINT` from a sequence, with
the time in `recorded_at`, so that the event order does not depend on the server clock.

Now the event ID is a UUIDv7. Steps 1 and 2 of RFC 0056 do not disqualify option B, and
RFC 0056 has a proposal to build it. One read has no verdict: the statistics of assignment
at 1 million events.

- **Source:** [RFC 0056](../../canon/rfc/0056-sequential-event-id.md)
- **Next step:** The developer decides on the proposal in "Decision" of RFC 0056.
- **Done when:** `make check` passes with option B, and RFC 0056 records step 3 and the
  read of `statistics_read_assignment`, each against its limit.
- **Estimate:** 44 hours.
  - 16 hours: change `sql/` and the lineage files.
  - 8 hours: change the QA checks and the pgTAP tests.
  - 8 hours: change the SDK and the portal.
  - 4 hours: change ADR B02, SOP 0002, RFC 0055 and the manual.
  - 8 hours: run step 3 on the build branch, and record it.
- **Approval:** needed, because the build changes each table key and about 90 lineage files.
