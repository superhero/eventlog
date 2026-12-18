As the developer of a consumer, I want the open options of RFC 0057 decided or built, so that no
work is lost and no side effect runs two times when a consumer dies.

Now options A and D (the idempotent flag) are built, SOP 0010 step 10 is fixed (R7), and
option C is rejected. Option E is E1: the developer rejected E2 on 2026-12-14 (question 5).
The guide for option E is written. Options B, F, G and H stay open.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md)
- **Next step:** Start the subtask sdk-reconnect.
- **Done when:** each subtask is done or dropped.
- **Estimate:** 2.5 days, the total of the subtasks.
  - 1.5 days: sdk-reconnect.
  - 1 day: graceful-stop-and-dead-letter-tools.

Item 1 of "Recommendation and order of work" (R3, R5, R6) belongs to each consumer, outside
this repository.
