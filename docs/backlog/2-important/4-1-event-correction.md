As a writer with the permission to correct, I want to put an event between two events of the
log, so that the history of a root is correct, with no change to the other event IDs.

Now no entry point writes a correction. RFC 0056 gives the conflicts and the questions.

- **Source:** [RFC 0056](../../canon/rfc/0056-sequential-event-id.md), "Corrections (issue
  #28)"
- **Blocked by:**
  - `sequential-event-id-build`
- **Next step:** Build the entry point with SOP 0002, after the answers of the developer to
  questions 1 to 6 of "Corrections (issue #28)".
- **Done when:**
  - Events 1, 2 and 3 of one root are published, then a correction after event 1.
  - pgTAP proves the `event queued` row, the position between events 1 and 2 (1.1 with the
    rule, see question 1 of RFC 0056), the timeline order 1, the correction, 2, 3, and that
    no other event ID changed.
  - A probe or an SDK scenario proves that a consumer on a different connection gets the
    notification (SOP 0021, step 1).
  - The rules of `qa/replay-order.js` hold on a log with the correction.
  - An ordinary append cannot give a position.
  - RFC 0056 records the answers, and ADR B02 and ADR B05 state the rule for a correction.
- **Estimate:**
  - Process time: about 40 minutes.
    - `make check`: about 10 minutes (RFC 0064), 4 runs.
  - AI work: 500k to 1M tokens.

`event_id_lower_bound` searches the integer IDs (RFC 0056). With a fractional ID, its step
`found + 1` can pass the first ID of a time, or end on no ID. A correction needs a search that
takes the lowest ID from the integer before it.
