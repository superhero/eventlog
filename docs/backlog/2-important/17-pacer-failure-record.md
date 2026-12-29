As an operator, I want a durable record of each failure of the pacer, and to hold or release the work
that fails, so that I can see and stop a failure that repeats.

Now a failure is only a warning in the server log, once for each item in each run. A new run forgets
the count of the failures and the pause before the next try.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Review of the schedule
  before the decision", and issue #32
- **Next step:** Write the options for the record in RFC 0035: an event for a change of state, or a
  row of its own. Then ask the developer to select one.
- **Done when:** a failure and its recovery each have one record, a held schedule or group is not
  tried, and tests cover a hung round, a maintenance stop and a long deadline.
- **Estimate:**
  - Process time: `make check`: 10 to 15 minutes, 2 runs.
  - AI work: unknown.
