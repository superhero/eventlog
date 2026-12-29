As an operator, I want a durable record of each failure of the pacer, and to hold or release the work
that fails, so that I can see and stop a failure that repeats.

Now a failure is only a warning in the server log, at most once each 60 s for one item. A new run
forgets the count of the failures and the pause before the next try.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Review of the schedule
  before the decision", and issue #32
- **Next step:** The developer selects an option of RFC 0035, "Options for the record of a failure":
  the server log, events (recommended) or a row.
- **Done when:** a failure and its recovery each have one record, a held schedule or group is not
  tried, and tests cover a hung round, a maintenance stop and a long deadline.
- **Estimate:**
  - Process time: `make check`: 10 to 15 minutes, 2 runs.
  - AI work: unknown.
