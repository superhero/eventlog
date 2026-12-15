As the developer of this project, I want the event ID as a `BIGINT` from a sequence, with
the time in `recorded_at`, so that the event order does not depend on the server clock.

Now the event ID is a UUIDv7. Steps 1 and 2 of RFC 0056 do not disqualify option B, and
RFC 0056 has a proposal to build it. One read has no verdict: the statistics of assignment
at 1 million events.

The developer proposed a `NUMERIC` key as an alternative (issue #4): integers from the same
sequence, and exact fractional positions for corrections. Steps 1 and 2 measured it on
2026-12-15 ("NUMERIC against uuid and bigint"). Against option B it makes the tables 2.1 %
smaller, and the timelines, the roots pages and the statistics of events 3 to 11 % dearer.
Its correction entry points and their effect on the projections and the consumers are open
design items.

- **Source:** [RFC 0056](../../canon/rfc/0056-sequential-event-id.md)
- **Next step:** The developer chooses option B or the `NUMERIC` key, in "Decision" of
  RFC 0056.
- **Done when:** `make check` passes with the chosen key, and RFC 0056 records step 3 and
  the read of `statistics_read_assignment`, each against its limit.
- **Estimate:** 44 hours.
  - 16 hours: change `sql/` and the lineage files.
  - 8 hours: change the QA checks and the pgTAP tests.
  - 8 hours: change the SDK and the portal.
  - 4 hours: change ADR B02, SOP 0002, RFC 0055 and the manual.
  - 8 hours: run step 3 on the build branch, and record it.
  - With the `NUMERIC` key, 16 hours more: design and test the correction entry points and
    the allocation of a position, and how the projections and the consumers handle a
    correction.
- **Approval:** needed, because the build changes each table key and about 90 lineage files.
