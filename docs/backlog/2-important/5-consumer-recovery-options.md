As the developer of a consumer, I want the open options of RFC 0057 decided or built, so that no
work is lost and no side effect runs two times when a consumer dies.

Now options A and D (the idempotent flag) are built, SOP 0010 step 10 is fixed (R7), and
option C is rejected. Option E is E1: the developer rejected E2 on 2026-12-14 (question 5).
The guide for option E is written. Option G is built: the SDK helper `startConsumer`
(2026-12-19). Since 2026-12-21, the chaos test covers a graceful stop, a hung consumer and a
crash of the server. Options B, F and H have a result and a recommendation (questions 10 to 12).

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md)
- **Next step:** The subtask recovery-options-decision.
- **Done when:** each subtask is done or dropped.
- **Estimate:**
  - Process time: the subtask recovery-options-decision.
  - AI work: the subtask recovery-options-decision.

Item 1 of "Recommendation and order of work" (R3, R5, R6) belongs to each consumer, outside
this repository.
