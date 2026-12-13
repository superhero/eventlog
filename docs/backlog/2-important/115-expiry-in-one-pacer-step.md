As an operator, I want a pacer step to expire a bounded number of queued events, so that a
backlog with many passed assignment deadlines does not hold the lock of its consumer group.

Now `consumer_queues_step` expires all of them in one transaction. No run measured it.

- **Source:** [RFC 0062](../../canon/rfc/0062-due-work-in-due-time-order.md)
- **Next step:** Measure one step with 1,000, 10,000 and 100,000 passed deadlines.
- **Done when:** no step holds its lock for more than 750 ms with 100,000 passed deadlines.
- **Estimate:** 1 day.
  - 3 hours: the measurement.
  - 5 hours: a limit for each step, its tests, and the record.
