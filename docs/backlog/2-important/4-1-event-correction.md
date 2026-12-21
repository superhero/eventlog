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
  - pgTAP proves the `event queued` row, the position 1.1 from the rule, the timeline order
    1, 1.1, 2, 3, and that no other event ID changed.
  - A probe or an SDK scenario proves that a consumer on a different connection gets the
    notification (SOP 0021, step 1).
  - The rules of `qa/replay-order.js` hold on a log with the correction.
  - An ordinary append cannot give a position.
- **Estimate:**
  - Process time: about 40 minutes.
    - `make check`: about 10 minutes (RFC 0064), 4 runs.
  - AI work: 500k to 1M tokens.
