# RFC 0057: Consumers that die with work in flight

2026-12-08 · Developer and Claude Code · Outcome: option A decided and built as
recovery modes (see "Decision"); the chaos test is built (question 8); the connection
watcher is a loop (run e, 2026-12-09); option E is E1, E2 rejected (question 5,
2026-12-14), and its guide is written (2026-12-19); option G is built in the SDK
(2026-12-19); the chaos test covers a graceful stop, a hung consumer and a crash of the
server (2026-12-21); the stop has a time limit, the handbook has the procedure for a hung
consumer, and B and H get no build (2026-12-24, questions 10 to 12); option C is rejected

## Problem

A consumer runs a long side effect. The side effect must not run twice, must not be lost,
and must always get a reported result. When a consumer process dies with work in flight,
the system loses that work, and nothing reports it.

Target: no lost work, no side effect that runs twice, and a result for each event, also
"outcome unknown".

## Root causes

| #   | Cause                                                                                                                                                                                                    | Owner                                                          | Evidence                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| R1  | Confirmed, not finalized work of a closed connection becomes a dead letter. No other consumer gets it, and no consumer is told. A consumer that confirms early has all its in-flight work in this state. | Event database (design, RFC 0028, RFC 0029)                    | `lineage/0073`, lines 82–101 dead-letter confirmed rows; lines 103–119 release only unconfirmed rows. |
| R2  | An abrupt kill and a replacement are the same to the system. A new process is a new connection, so a new consumer (ADR B05). Recovery by the identity of a consumer cannot apply.                        | Event database (design)                                        | ADR B05.                                                                                              |
| R3  | Nothing handles the dead letters automatically. The read and the handle entry points exist.                                                                                                              | Consumer                                                       | RFC 0029.                                                                                             |
| R4  | A producer cannot append an event only when its root is new. A producer that reads its input again publishes a second event, with a new event ID.                                                        | Event database (no conditional append) and producer (no check) | The append entry points.                                                                              |
| R5  | The resource of a side effect is released only by the process that ran it.                                                                                                                               | Consumer                                                       | The design of the consumer.                                                                           |
| R6  | A lost consumer connection ends consumption until the process restarts. Nothing connects again.                                                                                                          | Consumer; the SDK gives no help                                | `src/sdk`.                                                                                            |
| R7  | SOP 0010, step 10, says that a restarted consumer reads its old confirmed work in the ongoing list. After the closure, that work is a dead letter, not ongoing.                                          | Documentation                                                  | SOP 0010, RFC 0029.                                                                                   |

## Fixed at HEAD

- Any connection can handle a dead letter, and the admin portal lists and handles them
  (RFC 0051, RFC 0054). This is tooling. It does not recover work.
- An administrator can unregister another consumer, and the consumer gets a notification
  (RFC 0051, not committed). It releases only unconfirmed work.
- The `aggregates` projection has the aggregate and the root as its key (RFC 0055). A
  conditional append can use it (option D).
- R1 to R7 stay open.

## Options

### A. Recovery of confirmed work

A closure gives the confirmed, not finalized work of the closed consumer back to its group,
instead of a dead letter. A free consumer gets it again.

- A group sets a recovery policy with an event, as for a pace: the number of attempts.
  Without a policy, the group keeps today's dead letters.
- A new event "event recovered" releases the confirmed row: the row loses its consumer and
  its confirmation, and keeps its place in the event order. The attempt count goes up.
- After the last attempt, the work becomes a dead letter, as today.
- The notification gives the attempt number, so the consumer knows that another consumer
  took this event before.
- The closed connection cannot finalize the event, so the old consumer cannot complete it
  after the recovery.
- Fixes: R1, R2. A replacement and an abrupt kill both recover, because the group recovers,
  not the old consumer.
- Cost: no added work on the publication or the confirmation path. The recovery runs only
  in the branch where a check finds a closed connection. One column on `consumer_queues`.
  One more value in each notification.
- Risks:
  - A side effect can run twice. The old consumer can have started it. Option E is
    necessary with A.
  - The notification forms change (`tests/event-publishing.feature`). The SDK checks for 8
    values, so an old SDK fails on 9.
  - A process whose connection is lost, but which keeps running, can continue its side
    effect while another consumer starts it. The consumer must stop its side effects when
    it loses its connection (option G).
  - A group without events or registrations keeps the work until its next one
    (RFC 0027). A replacement registers, so it recovers the work.

### B. Lease or heartbeat

A consumer renews a lease for each item. Expired leases are recovered.

- Fixes: a hung consumer with an open connection.
- Cost: periodic writes for each item in flight, and a poll. The developer rejected a
  poll (RFC 0027). The connection already acts as the lease (RFC 0026, RFC 0028).
- Not recommended. A time limit on confirmed work, applied by the pacer, is a later
  option for a hung consumer (ADR E04).

### C. Dead-letter notification

When a check records a dead letter, it notifies the online consumers of the group.

- Fixes: R3 without a poll.
- Cost: only in the closure branch.
- Risk: a notification is lost when no consumer is online. A consumer must also read the
  open dead letters when it registers.

### D. Conditional append

A producer appends only when the root has no events, or only when the last event of the
root is a given event ID.

- The append already takes the lock of the aggregate (`lineage/0007`, line 16). Under it,
  one probe of the `aggregates` key gives the answer without a race.
- A refused append raises its own SQLSTATE, with the event ID that exists. The producer
  then skips the input.
- Fixes: R4.
- Cost: one index probe, only for appends that ask for it. Needs a benchmark.
- Risks: RFC 0056 can change the lock. The batch forms (RFC 0052) need the same option.

### E. Attempt record and "outcome unknown"

The event ID is the same for each attempt of one publication. It identifies the work to
the side effect. It does not find a second publication of the same item (option D does).

- Before the side effect starts, the consumer records the attempt with the event ID, and
  the record commits.
- A consumer that gets an event with an attempt number above 1:
  - no record: the side effect did not start, so it starts it;
  - a record without a result: it reports "outcome unknown", or asks the external system;
  - a record with a result: it publishes the result again, and finalizes.
- Where to keep the record:
  - E1: in the store of the consumer. No load on the log.
  - E2: an opt-in checkpoint event on the consumer's connection. One more append for each
    item. Rejected on 2026-12-14 (question 5). Measured with stand-ins (run c): 9 to 11 %
    more server time for each item, 0.27 to 0.35 of a confirmation. The commit and the round
    trip of the checkpoint are not measured.
- With A and E, delivery stays at least once. The side effect is done at most once, or
  reported as unknown.

### F. Graceful stop

The graceful stop works today: stop listening, unregister, finish the work in flight, then
close.

- A gap: work that does not finish in time becomes a dead letter. With A, it is recovered.
- Optional: an entry point that gives back confirmed work that has not started, with no
  attempt counted.
- Cost: none on the hot path. A new entry point, revoked from PUBLIC (ADR C01).

### G. Reconnect in the SDK

A consumer helper in the SDK: one connection with keepalives, identify, listen, register,
and a new connection with backoff after a loss, as a new consumer.

- It gives the side effect a stop signal when the connection is lost.
- Fixes: R6, and the risk of A for a process that keeps running.
- Cost: none on the database.

### H. Dead-letter policy and tooling

- The portal already lists and handles dead letters. Add a handled reason, and a bulk
  handle with the bulk helpers (RFC 0052).
- Alert on open dead letters with `statistics_read_dead_letters`.

## Recommendation and order of work

1. The consumer, with no change in the log: handle dead letters (report "outcome
   unknown", release the resource, mark as handled), check for a second publication of an
   item, and stop the process or connect again after a connection loss (R3, R5, R6).
2. SOP 0010: fix step 10 (R7), and state the trade-off of an early confirmation for a long
   side effect.
3. Option A, with the attempt number in the notification, and the SDK change.
4. Option E: document E1 in SOP 0010 and the guides. E2 is rejected (question 5). Done: the
   guide [Prevent a second side effect](../../manual/guide/prevent-a-second-side-effect.md).
5. Option D, with the SDK option.
6. Option G in the SDK. Built: `startConsumer` ("Option G: the consumer helper").
7. Options C, F and H, if the chaos test still shows a need. Result (2026-12-21): see
   "Graceful stop, hung consumer, long side effect and restart". B, F and H are decided
   (questions 10 to 12).

## Benchmarks and tests

- Isolated (ADR A09, SOP 0006, limits set before the run):
  - the check branch with recovery, against a dead letter;
  - the notification with the attempt number, against today's form;
  - an append with the condition, against a plain append.
- Overall: capacity A-B for a publication and its confirmation. Expect no change, because
  A touches only the closure branch.
- pgTAP:
  - a closure with confirmed work in a group with recovery appends "event recovered", and
    a free consumer gets the work with attempt 2;
  - after the last attempt, the work is a dead letter;
  - a group without a policy keeps today's dead letters;
  - a replay gives the same state;
  - a conditional append on a root that has events fails;
  - two conditional appends for one new root: one succeeds.
- `qa/replay-order.js`: "event recovered" comes after the "connection closed" of its
  consumer.
- SDK features (`make check-sdk`): the attempt number, the reconnect, the stop signal.
- Chaos test, to run again after each step:
  - a consumer group with 4 or more consumer processes, each with a long side effect;
  - a fake external system records each side effect with the event ID and the item key;
  - a steady publication rate, and a producer that can read its input again;
  - abrupt kills, graceful stops with a stop time longer than the longest side effect,
    and replacements with a new process;
  - for each item one verdict: lost, side effect twice, result twice, false failure,
    reported unknown, correct;
  - pass: 0 lost, 0 side effects twice, a result for each item, 0 open dead letters, 0
    resources held at the end;
  - from the database: publications for each item (1), confirmations, finalizations,
    recovered events, dead letters, and the time from a death to the next assignment of
    its work.

## Open questions

1. Is recovery the default for a new group, or opt-in? How many attempts by default?
2. The attempt number: a ninth notification value, or a separate read?
3. Does option A change the term "dead letter" in the ubiquitous language, and ADR E02?
4. Option D: "root is new" only, or also "last event ID"? Also for the batch forms?
   **Answer (developer, 2026-12-08):** an `idempotent` flag on the contract. An append of an
   idempotent event to a root that already has that event is skipped, and is not published.
   The call returns the ID of the existing event, with no error. The batch forms follow the
   same rule. Built (see "Design" and "Idempotent events and the connection watcher").
5. E1 or E2 for the attempt record?
   **Benchmark (2026-12-12):** E2 costs 206 to 262 µs of server time for each item on the
   benchmark host, 9 to 11 % of an item, and one more log row of 382 bytes. No cost is found
   for consumers that do not use it. The commit and the round trip of each checkpoint are not
   measured. E1 puts no load on the log. The developer decides.
   **Answer (developer, 2026-12-14, [issue #2](https://github.com/superhero/eventlog/issues/2)):**
   E1. E2 is rejected. The log already takes ordinary application events, which can record
   an attempt and its result. E2 gives no transactional guarantee for an external side
   effect, so a system feature adds no value. No system event, queue column or SDK entry
   point for E2. The benchmark results stay as a record.
   - The application sets the limits of each atomic action, makes repeated actions safe
     where it can, and selects the recovery mode of the subscription.
   - With `ACK_RECOVERY`, confirm before an unsafe action starts. Confirmed work that does
     not finish becomes a dead letter, which the application reconciles.
   - When necessary, record the attempt before the action and the result after it, as
     ordinary application events. An attempt without a result does not prove that the
     action occurred.

   **Result (2026-12-19, Claude Code):** the guide
   [Prevent a second side effect](../../manual/guide/prevent-a-second-side-effect.md) shows
   the attempt record before the side effect and the result record after it, as events of an
   application aggregate, how to select the recovery mode, and how to reconcile an unknown
   outcome.
   - The root of the records is the event ID of the queued event (option E).
   - The attempt record is a claim: its contract is idempotent, and each attempt appends it
     with a random value. The check of the idempotent append holds the lock of the aggregate,
     so only one attempt stores the record. A read and then an append would leave a gap,
     because a process whose connection closed can still run (option A).
   - One function serves attempt 1, an attempt above 1 and a dead letter. It does not read
     the attempt number.
   - The code passed the strict type check against `src/sdk/` (`make check-sdk`). It did not
     run against a database.
   - AI work: about 460k tokens, from the usage records of the agents: 266k for the plan and
     the review, 190k for the implementation.
6. Option C: a group notification for dead letters, or the read at registration only?
   **Answer (developer, 2026-12-08):** neither. The recovery mode is the automatic handling.
   A dead letter stays for manual work, for example in the portal. Option C is rejected.
7. An idle group keeps the work of a closed consumer until its next event or
   registration. Accept, or let the pacer check closed connections?
   **Answer (developer, 2026-12-08):** a guard, but not in the pacer: the pacer only paces.
   A second system job, `connection watcher`, runs each second. It compares the consumers
   that are online, draining or holding work with `pg_stat_activity`. For each group of a
   closed consumer, it calls `consumer_queues_assign_waiting`, which runs the closure (the
   recovery mode and limit apply) and assigns the recovered work. When nothing is closed, it
   writes nothing. It deletes its old `cron.job_run_details` rows. Built (see "Design" and
   "Idempotent events and the connection watcher"). Run d changed the interval to 2 seconds:
   each run starts a process of pg_cron, and at 1 second the job costs more than the limit of
   1 % of one core. Run e made the watcher a loop that the job starts each minute, and the
   interval is 1 second again (see "Watcher: the loop" and "Watcher: the interval").
8. Is the chaos test a make target in this repository, with stand-in consumers?
   **Answer (developer, 2026-12-08):** yes, with a feature file of scenarios that prove the
   expected recoveries, dead letters and failures for each recovery mode. The feature file
   must run in `make check-sdk` or in a new harness, not only exist (AGENTS.md). Built:
   `make chaos` runs `tests/chaos/consumers.feature`, and `make check-deep` runs it (see "The
   chaos test" in "Tests (RFC 0057)").
9. Does RFC 0056 keep the lock of the aggregate that option D needs?
   **Answer (2026-12-08):** yes. Option B of RFC 0056 makes the number after the aggregate
   lock, so the lock stays. The idempotent check runs under that lock, so two appends of one
   event to one root cannot both pass.
10. Option F, the stop. (a) No change. The SDK README tells the application to race `stop()`
    with a timer, and to exit. (b) `stop({ timeoutMilliseconds })`: after the limit, the helper
    aborts the stop signal and closes the connection, so the recovery mode applies. (c) (b),
    and an entry point that gives confirmed work back with no attempt counted.
    **Recommendation (Claude Code):** (b). The application cannot abort the signal of the
    helper, and a service that does not exit keeps the connection and the confirmed work (S2).
    No entry point: the unregistration already gives unconfirmed work back with no count (S1),
    and SOP 0010 can say to confirm when the work starts (S5).
11. Option B, the hung consumer. (a) No time limit in the system. The handbook gets the
    procedure: find the work in the ongoing list, end the connection, and the recovery mode
    applies. The handler sets its own time limit. (b) A time limit on confirmed work for each
    subscription, applied by a system job and stored as an event (ADR E04). It must be above
    the longest side effect (S4), and with `DLQ_RECOVERY` a second side effect can start while
    the first runs. (c) A lease (option B, not recommended). **Recommendation (Claude Code):**
    (a). S3 shows that the tools for an operator exist.
12. Option H. (a) Build nothing. (b) A count of open dead letters for an alert. (c) A handled
    reason. (d) A bulk handle. **Recommendation (Claude Code):** (a). S6 shows that the list,
    the statistics and one call for each dead letter are sufficient at this size.

**Decision of questions 10 to 12 (Claude Code, 2026-12-24).** The developer delegated the open
questions that need no input of the developer (session of 2026-12-24: "if there is things you
think you can work though without my input? if so then pls do"). The developer did not review
these decisions, and can change each one.

- **Question 10: (b).** `stop({ timeoutMilliseconds })`. Built ("The time limit of the stop").
- **Question 11: (a).** No time limit in the system. The handbook has the procedure (chapter 5,
  "A hung consumer").
- **Question 12: (a).** Build nothing.

## Decision (developer, 2026-12-08)

- Each subscription has a recovery mode, with three values:
  - `NO_RECOVERY`: when a connection closes, all its work in the events of the subscription
    becomes a dead letter, confirmed or not.
  - `ACK_RECOVERY`: unconfirmed work goes back to the group, and confirmed work that is not
    finalized becomes a dead letter. This is the default.
  - `DLQ_RECOVERY`: confirmed work that is not finalized also goes back to the group.
    Confirmed work that has a deadline becomes a dead letter (see the row "A deadline" in
    "Design").
- The mode is set for each subscription, not for each group.
- A recovery limit applies to `ACK_RECOVERY` and `DLQ_RECOVERY`. Each recovery of an item
  counts as one attempt: unconfirmed work in both modes, confirmed work in `DLQ_RECOVERY`.
  One counter for each group and event counts both kinds. After the limit, the item
  becomes a dead letter.
- Trust the database: no verification queries and no checks against fake data. No load on
  the hot path without a benchmark that justifies it.

## Design (Claude Code decided; the developer accepted it on 2026-12-09)

| Choice                                                                                  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How a subscription gets its mode and limit                                              | Two optional properties of "consumer group subscription registered" 1.0: `recovery_mode` and `recovery_limit` (1 to 1000). The contract changes in place.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Nothing is deployed, and the system contracts change in place (ADR A03, SOP 0011). Old bodies stay valid. A change of the mode is a removal and a new registration, as for a pattern.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| The names                                                                               | The developer's names, `NO_RECOVERY`, `ACK_RECOVERY`, `DLQ_RECOVERY`, in the contract, the column, the SDK and the portal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | One name for each concept (ADR F01). Other enum values in the contracts are lower-case words, such as `major`, so these names break that habit. No rule forbids them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Defaults                                                                                | `ACK_RECOVERY` and a limit of 3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | The developer chose the mode. A limit of 3 stops an item that kills each consumer that takes it, a "poison" item, after 3 recoveries, at the 4th closure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Change of today's behavior                                                              | Before, unconfirmed work of a closed connection went back to the group without a limit. Now, after 3 recoveries, at the 4th closure, it becomes a dead letter. An unregister still releases work without a count: a release is not a recovery.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | The developer's correction: the limit applies to `ACK_RECOVERY` too. No existing test closed one item more than 3 times.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Stored values                                                                           | `consumer_groups.recovery_mode TEXT` with a CHECK of the three values, and `recovery_limit INTEGER` with a CHECK of 1 to 1000. Defaults in the table and in the projection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | A structure event cannot create an enum type. The tests insert subscriptions directly, so the table needs defaults.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| The mode of a queued event                                                              | Read at the closure, not at the publication: `consumer_group_recovery (group, event_id)` reads the event, its routes, and the matching subscriptions of the group.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Zero cost on the publication. The routes are the match of each subscription and contract, so the read repeats the match of the publication without patterns.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Several matching subscriptions                                                          | The lowest mode (`NO_RECOVERY` before `ACK_RECOVERY` before `DLQ_RECOVERY`) and the lowest limit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The safest against a second side effect: work goes back only when each subscription accepts it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| No matching subscription                                                                | The defaults. This is the case after a removal of the subscription.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | A removal keeps the queued events (RFC 0019).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The index builder (review R1)                                                           | The group `index builder` has no subscription: the system queues its work (RFC 0031). It gets `ACK_RECOVERY` with no limit, a NULL limit from `consumer_group_recovery`. Its unconfirmed work goes back to the group at each closure, as before.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | The developer: keep the old behavior for this system group. A limit would make a build a dead letter after 3 runs that crashed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| The reserved group (review R2, security)                                                | The group `index builder` is reserved for the system. A subscription registration (`log_insert_with_retry`, the batch append) and `consumers_register_with_retry` refuse its normalized name with SQLSTATE 42501, for every role. The builder takes only "concurrent index scheduled" of `system derived behavior`. It dead-letters other work at once, unconfirmed and not run. So the test of the name in `consumer_group_recovery` is safe.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Before, a login with `publisher_log` could subscribe the group to its own event, with a `definition` in the body. The builder gave that text to pg_cron, which ran it as `owner_log` (ADR C04). The gap came from RFC 0031. The R1 change, no recovery limit for this group, made it worse: the item came back without a limit. A dead letter, not a silent skip: it does not come back to the group, and the dead-letter list shows it to an administrator. The system names of groups have no prefix, so the rule is the one name, not a prefix `system`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| A mode change (review R1)                                                               | A change is a removal and a new registration. Between the two, a closure applies the defaults. The safe order: register the new subscription first, then remove the old one. Until the removal, the lowest mode and limit of the two apply. With the same patterns, the second registration fails, so change the mode when no connection of the group closes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | No new event. Documented in SOP 0010 and handbook chapter 5.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A deadline (review R1, changed in review R2)                                            | With `DLQ_RECOVERY`, confirmed work that has an assignment deadline is never recovered. It becomes a dead letter at the closure, also before the deadline. The closure reads no clock, so it does not need the clock of the step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Recovered work whose deadline passes later expires at the step (RFC 0035), and the list calls it "expired", but its side effect can have started. The R1 fix compared the deadline only at the closure, so work recovered before its deadline could still expire (review R2, M1). The developer chose this rule. No schema change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| The recovery as an event                                                                | A new system event "event recovered", `{event_id, consumer_group_name, consumer_id}`, for unconfirmed and confirmed work. Only the system appends it (SQLSTATE 42501 for clients). It shares the trigger of the rare events (`on_time_work_event`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | "Event released" stays the event of an unregister, which does not count. One event for both kinds of recovery keeps one counter. The shared trigger adds no WHEN test to each append.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| The projection                                                                          | The row loses its consumer, its assignment and its confirmation, and `consumer_recoveries` goes up by 1. It keeps its event ID, so its place in the order. A replay onto a row that is not unfinished for that consumer fails (ADR B02).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | As a release. The confirmation time stays in the log.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Unconfirmed dead letters                                                                | "event dead-lettered" now accepts unconfirmed work. The six unconfirmed indexes and their queries exclude dead letters, and so do the checks of the index builder. The projections of "event released" and "event assigned" refuse a dead letter, so a replay onto a wrong state fails (ADR B02). The dead-letter list shows the row with a SQL NULL confirmation time. The portal shows such a row without the Confirmed step, and the time to the dead letter from the assignment. The statistics need no change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `NO_RECOVERY` and the limit make unconfirmed work a dead letter. Without the change, it would stay in the unconfirmed list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| The attempt number                                                                      | A ninth value of each work notification: the recovery count plus 1. With several groups in one notification, the highest. The SDK reads 9 values.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The consumer needs it before it starts the work. A separate read is a round trip for each event. The publication pays one constant; only an assignment of waiting work reads the count, with one key lookup for each group.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| The size limit                                                                          | The form and the group check include the attempt number.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | A payload must stay below 8000 bytes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Replay order                                                                            | A rule in `qa/replay-order.js`: each "event recovered" and "event dead-lettered" comes after its assignment and after the "connection closed" of its consumer. The old rule, a dead letter after its confirmation, is removed. `qa/connections-closed.js` makes an unconfirmed dead letter, so the rule reads one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | The projections need the assignment, and the closure decides.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Idempotent: the property (question 4)                                                   | An optional `idempotent` (boolean) in "contract registered" 1.0, stored in `contract.idempotent`. The system contract changes in place. `structure_read_contracts`, the SDK and the portal show it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Nothing is deployed (ADR A03, SOP 0011). A contract does not change (ADR D02). No performance effect.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Idempotent: one value for all versions (review W1, M2)                                  | The property belongs to the aggregate and the event name. `contract_allocate_version`, for a new and for a replayed version, reads the latest registered version of the same aggregate and event, after the lock of the key. Without `idempotent`, the new version takes that value, and the body stores `true`, so a replay projects the same contract. A different boolean is refused with SQLSTATE 22023, as the other checks of a registration. Without a registered version, also after the removal of all versions, the registration sets it, and the default is false.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Before, the flag belonged to each version, so a version that is not idempotent let a second event into a root, against "one event for each root, in any version". Only a registration pays the read, one key lookup. No benchmark: it is off the append path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Idempotent: the rule                                                                    | An append to a root that already has an event of the same aggregate and event name, in any version, is skipped. It is not published, and the call returns the ID of the first such event, with no error.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | The developer's answer. Any version counts, so a new version of the contract does not let a second event in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Idempotent: where the check runs                                                        | In the validation trigger, after the lock of the aggregate that `log_insert` takes. `contract_validate` returns the flag from its session cache. On a first validation, the query of the validator name also reads the flag, so it stays one query. The trigger returns no row, and the triggers after it, such as the connection record, do nothing. Each append entry point reads a NULL ID as a skip, and returns the ID that exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Benchmark run b, valid (control 0.993 single, 0.987 batch): an append that is not idempotent costs the lineage 1.007 (p25–p75 0.90–1.05) single and 0.972 in a batch of 100, against the reference. A lookup of the contract in `log_insert` costs 1.012 single and 1.038 in a batch, which fails the limit of 1.02. One place serves the single, queue, due and batch forms.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Idempotent: the lookup of the root                                                      | `aggregate_root_event_id`: the primary key of the projection `aggregates` gives the events of the root, and the event table gives their names. No new index.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Run d, a whole idempotent append, valid for a miss (controls 1.010, 0.987, 1.012): at 15 events, the size of a workflow, the projection 249 µs, the index 248 µs (0.989, p25–p75 0.83–1.11), the table 381 µs (1.52). At 1 event 236, 236 (1.025) and 369 µs (1.50). At 100 events 375, 302 (0.79) and 394 µs (1.04). The hit comparisons were not valid (controls 0.966 to 1.063); the probe there is only 10 to 13 µs of the projection. The probe alone, valid at 1 event (controls 1.005 and 0.993): projection 10.3 / 10.6 µs, index 6.3 / 6.0, table 5.0 / 3.7 (hit / miss); at 15, miss 28 / 5.9 / 3.8 µs. The faster probe does not make a cheaper append: the index is equal at 15 events, and the table costs 50 % more, because its row and its index are written in each append that is not skipped. The write of the index on each plain append is again not valid (control 0.928; index 0.997). No candidate passes the rule at 15 events, so the projection stays. A table that keeps the any-version rule must have a row for the first event of each root for each event name that has an idempotent version, written by the appends of every version of that name, and filled from the log when the first idempotent version is registered. It also copies the root out of the log. |
| Idempotent: the cache of the flag (review W1, L1, L2)                                   | A first validation caches the flag only when the contract row is in its snapshot. A NULL flag is read again after the validation, as for a validator that another path cached, and is cached only from a row. A skip also checks that the contract row exists. Without it, the insert goes on, and the foreign key rejects the event.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | L1: a race with a registration could cache false for an idempotent contract. L2: a stale cache after a removal could let an append of a removed contract succeed as a skip, because a skip inserts nothing for the foreign key to check. The read of the row runs only when the root has the event, a rare branch. No benchmark: the plain append path does not change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Idempotent: the isolation level                                                         | An idempotent append needs READ COMMITTED (SQLSTATE 25000, ADR C02). The test runs only in the idempotent branch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | An older snapshot does not see an event that committed while the append waited for the lock, and would store a second one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Idempotent: a replay                                                                    | Only a live append is checked: it has no connection when the validation trigger runs. A replay gives the stored connection, so it inserts the event, and fails on a state that already records it (ADR B02).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | ADR B02: a replay never skips.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Idempotent: the IDs of a batch                                                          | One ID for each item, in item order. A skipped item gives the ID that exists. Two equal items give the ID of the first, because the second item sees the first in the same transaction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | The developer: "two equal idempotent events in one batch give the first ID".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Idempotent: a schedule (changed in reviews W1, M1, and W2, M1)                          | A schedule of an idempotent event is allowed. A run whose root has the event publishes nothing: "schedule run" records the ID that exists and `"skipped": true` (system contract changed in place, SOP 0011). For a skipped run, `on_schedule_run` compares only the aggregate, the root and the event name, so the schedule goes on also when the event that exists has another version or body. `log_insert_and_queue_due` has a trailing `INOUT skipped BOOLEAN`: true in its skip branch, which also reads the ID that exists, and false otherwise. `schedules_run` reads the flag, with no lock or read of its own. The client forms (`_with_retry`, the batch) do not change; they pass a variable and do not return it. xmin cannot show the skip: the pacer runs each run in a subtransaction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Before W1, the projection compared the version and the body of the event that exists, and the run failed on each try: the schedule stalled. W1 took the aggregate lock and read the first event of the root before the append. Run W2 a (`schedule-skip`, roots of 15 events), limits set before the run (control 0.98 to 1.02; the flag stays unless it is above 1.02 over W1 in a case): hit valid (control 0.998), W1 676 µs, flag 568 µs (0.83, p25–p75 0.78–0.87). Miss not valid (control 0.965), W1 645 µs, flag 516 µs (0.80, 0.72–0.85), far outside the control spread (0.90–1.07). The flag does less work in each case, so no rerun.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Watcher: the job (question 7, changed in run e)                                         | `connection watcher`, `* * * * *`, `CALL connections_watch (every => '1 second')`. The run loops until second 59 of the minute in which it started, with a round each interval, as the pacer does. `cron.max_running_jobs` stays 5 (SOP 0008).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Run e (see "The connection watcher as a loop"): the job of one run for each round paid the start of a process of pg_cron in each round. The developer asked for the loop. The watcher keeps its own slot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Watcher: the scan                                                                       | `consumers_closed_groups`: one read of the activity for the online and draining consumers, with the logic of `consumer_queues_release_closed`. It also finds the groups with unconfirmed work of a connection that is recorded as closed: a closure skips a group whose lock is taken, and that work is not on a draining consumer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Run b, valid at 1000 consumers (control 1.019): the scan 0.95 ms, a lookup for each consumer 16 ms (17 times). Run d, valid at 10 consumers (control 0.985): 64 µs against 198 µs (3.1 times, p25–p75 2.8–3.3). At 100 consumers 148 µs against 1.67 ms (11 times), control 0.963, not valid, but far outside the spread. The scan is cheaper at each size.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Watcher: the transactions                                                               | Each group is one transaction: the run commits before each group after the first, and at the end of each round. The sleep is a transaction of its own, with a COMMIT before and after it, as in the pacer, so the next round reads a new clock. A failure in a group, or in the scan, is logged once in a run, and the run goes on with the next group or round (ADR B03). Not SECURITY DEFINER, as the pacer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | The assignment of one group can try-lock other groups of the closed consumer. One transaction for two groups could then hold a later group while it waits for an earlier one (RFC 0036). Before the loop, a scan error ended the run, and the next run came within one interval. In a loop, that would stop the watcher until the next minute.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Watcher: no stacking (changed in reviews W2 and W3, in run e, and in reviews L1 and L2) | A transaction advisory lock (review L2): a second run returns at once while one runs. pg_cron also starts no second run of a job while one runs. A manual call that holds the lock when the job starts its run gets the minute of the job: the run of the job returns, and no run watches after the manual call ends, until the next minute. In a procedure, a new transaction starts at once after each COMMIT. So the run takes the lock at its start and again after each COMMIT, and returns if it cannot. The lock is then held through each group and each sleep, until the next COMMIT. Each COMMIT and each abort releases it, so an error or a cancel leaves no lock, also for a manual call in a long session. The blocks of the delete, the scan and the groups only log a warning and go on; a cancel is not caught, and aborts the run. The scan and each group warn once in a run; the delete warns in each run. With `run_for` zero and one group or less, the run makes no COMMIT, and the lock ends with the CALL, or with the transaction block. An idle round makes 2 try-locks, after the COMMIT before and after its sleep, and no unlock. A test stops a running loop in this way: it takes a session lock on the same key, `hashtext(...), 0` in both places, which waits for the next COMMIT of the run. It holds the lock until two polls about 1 s apart find no run that is active or starting, and then releases it (`qa/watcher.js`). Before review L2, a session lock with an unlock before each COMMIT and four blocks that released it on a cancel. Review L1 rejected the transaction lock with a wrong reason: it took the lock to end at each COMMIT before the sleep. | Review L2: each abort ends the transaction lock, so no error or cancel can keep it, and no cancel handler is necessary. Test: case 15 of `qa/connections-closed.js` cancels a run in its sleep (the `where` field of the error names `pg_sleep`), then with timeouts from 1 to 144 ms at other statements, such as the scan, and in the delete behind a lock on the run rows. It checks each time that the session keeps no advisory lock. pgTAP: a run holds a transaction lock, not a session lock. Run L2 (`watcher-xact`, see "The transaction lock of the watcher"): the part valid (control 0.984), session 5.00 µs, transaction 1.32 µs (0.28, p25–p75 0.24–0.61). The round not valid (control 1.149), session 23.1 µs, transaction 21.0 µs (0.92, p25–p75 0.74–1.05). The part is as expected: the transaction lock is cheaper. The round is not evidence. Earlier: run W2 b (`watcher-lock`, an idle run with no consumers), valid (control 1.008), W1 20.09 µs, blocks 20.33 µs (1.002). Run W2 a was not valid (control 0.76).                                                                                                                                                                                                                                                            |
| Watcher: the connection of the job                                                      | An idle round appends nothing, so the connection of the run is not recorded (ADR B05). The pgTAP test runs the watcher first in its new session, and shows that the session connection stays not recorded. Later it counts the events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | pg_cron opens a new connection for each run, now one each minute.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Closure: the test of the record (reviews W1, L3, and W2, L1)                            | `consumer_queues_release_closed` tests the "connection closed" record in a second statement, inside the branch of the try-lock. Under READ COMMITTED, that statement takes a new snapshot after the lock. A commit is visible before its locks are released, so the record that another group committed is seen. In one expression with the lock, the snapshot was from before the lock, and two groups could both record one closure. Under REPEATABLE READ or SERIALIZABLE, the snapshot stays from before the lock. Then the primary key of `connections_closed` refuses the second record with 23505. Under SERIALIZABLE, PostgreSQL gives 40001 in its place only when the other transaction is also SERIALIZABLE. The watcher records closures under READ COMMITTED. The `log_insert` of the record is in a sub-block that raises 23505 again as 40001, with a clear message. So the promise of ADR C02 holds under REPEATABLE READ and SERIALIZABLE (reviews W3, W4). Test: case 13 of `qa/connections-closed.js`, with real connections. pgTAP cannot show it: it has one session, and the race needs a commit of another session after the snapshot (no dblink, ADR A02).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | No test of the READ COMMITTED race: it needs a commit between the snapshot and the try-lock of one expression, in a narrow window. No benchmark: one more statement and one sub-block only when a closed connection is found and recorded, a rare branch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Watcher: the pacer                                                                      | The pacer stays only for pacing. Both take the group lock, so they wait for each other.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | The developer's answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Watcher: the run log (changed in run e)                                                 | A delete of the job's run rows older than 10 minutes, once at the start of each run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | The job adds one row each minute, so one delete in each run is enough. The window in the first 2 seconds of a minute, and its rule that the window must be at least the interval, are gone. This is the design of the pacer. No new benchmark: run c measured a delete once each minute against a delete in each run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Watcher: the interval (changed in run e)                                                | 1 second, as the developer first asked. The value is only in the command of the job (`lineage/0181`), its pgTAP test and its scenario. A future configuration file sets it (RFC 0058).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Run e, valid at 1000 consumers (control -0.02 % of one core): the loop at 1 second costs 0.22 % of one core (p25–p75 0.17–0.25), the limit is 1 %. The job of run d at 1 second costs 1.07 % (1.05–1.18).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Watcher: the loop (run e)                                                               | `connections_watch (every INTERVAL, run_for INTERVAL DEFAULT NULL)`. Without `run_for`, the run ends at second 59 of the minute in which it started, and its last sleep ends then, so the last round runs at second 59. With `run_for`, a test gives the length, and zero gives one round with no COMMIT. An interval below 100 ms is refused with SQLSTATE 22023 (review L1), so a wrong value cannot make the loop use much CPU. Worst-case delay after a crash: about the larger of the interval and the gap at the end of a minute (about 1 s and the start of the next run), plus one round. A closure is found by the next round, and the gap at the end of a minute replaces one interval; it does not add to it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | The end at second 59 keeps a run inside its minute, also after a late start, so pg_cron starts the next run at the next minute. A longer run would end in the next minute: then pg_cron queues the next run and starts it when the run ends (pg_cron README; not tested here). Run e, at 1 second: the gap from the end of a run to the start of the next was 0.98 to 1.01 s (6 gaps). The delay after a crash was at most 1.00 s (119 closures, 6 of them in the last 1.5 s of a minute), against 1.10 s for the job of run d.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Watcher: the QA (changed in run e)                                                      | The integration run pauses the job and stops a running loop (`qa/watcher.js`): it takes a session lock on the key of the watcher, and holds it until two polls about 1 s apart find no run that is active and no newest run row of the job that is `starting` or `running` (reviews L1 and L2), so the probes decide when a closure is found. `qa/connections-closed.js` case 14 runs the watcher for 4 seconds (`run_for`) while a real connection closes, and checks the recovery and the length of the run. Case 15 cancels a run with a statement timeout during its sleep, and then at other statements, and checks each time that its session keeps no advisory lock (reviews L1 and L2). The pgTAP test runs one round (`run_for => '0'`). The chaos test waits until a run is active before it kills the consumer. `qa/replay-structure.js` counts the paused job as active.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Without the pause and the stop, a loop races the probes that test a closure at the next assignment. A paused job starts no run, but a run that started goes on until the end of its minute.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### Not done

- The connection watcher does not find a hung consumer whose connection stays open. Option
  B, a time limit on confirmed work, stays open (ADR E04, question 11).
- The idempotent property has no "last event ID" condition (open question 4 asked for
  both). Only "the root has this event" is built.
- Unconfirmed work with a deadline is recovered, and expires at a step after its deadline,
  as a released item does (RFC 0035). It did not start, so this is correct.
- Options B to H stay open.

## Option G: the consumer helper (Claude Code decided, 2026-12-19)

The SDK has `startConsumer` (`src/sdk/consumer.ts`). It connects, identifies the connection,
listens and registers it in its groups. After a lost connection, it waits, then connects
again as a new consumer. Each call of the handler gets the client, the consumer ID and the
stop signal of its connection. The developer can accept or change the design below.

| Part         | Decision                                                                                                                                                                                                                                                                                                          | Reason                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Client       | `createClient: () => Client`, a new client for each connection. The SDK exports `consumerClientDefaults`.                                                                                                                                                                                                         | RFC 0046: the application gives the client, and the SDK imports only the types of `pg`. A client connects one time only. |
| Alternative  | `connection: ClientConfig`, and the SDK makes the client. Not built.                                                                                                                                                                                                                                              | The helper could then guarantee the keepalives, but it changes RFC 0046. The developer can choose it.                    |
| Wait         | From half the ceiling to the ceiling. The ceiling is 200 ms after the first failure, doubled after each, at most 10 s.                                                                                                                                                                                            | The pause of the pacer (`lineage/0190`) has the same values. The jitter spreads the consumers that lost one server.      |
| Signal       | An `AbortSignal` for each connection. It aborts at the first `'error'` or `'end'` of the client, or at a fatal error of a handler (severity FATAL or PANIC, or SQLSTATE class 57P) when `SELECT 1` on the consumer client also fails. A fatal error of another connection, for example a pool, goes to `onError`. | Node.js `AbortController`. node-postgres gives the fatal error to the active query before it emits `'error'`.            |
| Stop         | Unlisten, unregister each group, wait for the handlers, close. The signal does not abort.                                                                                                                                                                                                                         | The work in flight finishes (option F). A loss during the stop aborts the signal.                                        |
| Errors       | `onError` is necessary. A failure of the first connection rejects the start.                                                                                                                                                                                                                                      | A wrong password or a missing role is a configuration error.                                                             |
| Confirmation | The handler completes, confirms and finalizes.                                                                                                                                                                                                                                                                    | The application keeps its confirmation policy (SOP 0010, step 8).                                                        |

Sources:

- node-postgres, <https://node-postgres.com/apis/client>: `keepAlive`,
  `keepAliveInitialDelayMillis`, `connectionTimeoutMillis` (no limit by default), and the
  events `'error'` and `'end'`. The installed `pg` 8.23.1 (`lib/client.js`) shows that a client
  connects one time only, and that a terminated connection emits `'error'` two times, then
  `'end'`.
- Node.js, <https://nodejs.org/api/net.html> (`socket.setKeepAlive`: 10 probes of 1 s by
  default), <https://nodejs.org/api/globals.html> (`AbortController`) and
  <https://nodejs.org/api/timers.html> (`setTimeout` of `timers/promises` with a signal).
- PostgreSQL, <https://www.postgresql.org/docs/current/sql-listen.html>: a new session must
  listen again. <https://www.postgresql.org/docs/current/functions-admin.html>:
  `pg_terminate_backend` with a timeout waits until the process is gone.
- AWS Builders' Library, "Timeouts, retries and backoff with jitter": exponential backoff, a
  cap and jitter. It gives no formula, so the formula is a choice.

Tests: `tests/sdk/consumer-helper.feature`, 19 scenarios (27 tests with the examples), in
`make check`. The test gives the helper its wait and its random value, so no step waits for or
asserts a time (SOP 0021). The owner ends the server process with `pg_terminate_backend`.
After the review, three scenarios were added: a fatal error of another connection, a stop
during a connection attempt, and a loss during a stop. The scenarios passed 3 times in a row
with `make check-sdk` (75 to 77 s each). Before the review, four changes of the helper each
made scenarios fail, so the scenarios can find them: no abort at a loss (2 scenarios), a fixed
wait (8), a stop that does not wait for the handlers (1), and a report of the fatal error of a
handler (1). The review changed the code path of the last one, and that change did not run
again.

Limits:

- Node.js finds a silent loss on an idle connection after about 40 s (30 s, then 10 probes
  of 1 s). node-postgres cannot set the interval or the count, and has no
  `tcp_user_timeout`. A statement that waits for a silent server waits for the limit of the
  operating system. The helper adds no heartbeat.
- `stop()` without a time limit waits for a handler that does not end. Since 2026-12-24, it
  takes a time limit ("The time limit of the stop").
- The helper does not wait for the handlers of a lost connection before it connects again.
- A new connection can register before the old server process ends. Then the connection
  watcher finds the closure within about one interval, not the registration.
- The chaos test covers a crash of the server, in the same container (S7, 2026-12-21). It does
  not cover a stop and a start of the container.

AI work, from the usage records of the agents: about 760k tokens. 264k for the plan, 124k for
the reviews, 369k for the implementation and its fixes. The estimate of the backlog item was 400k to
700k tokens.

## Benchmark plan (SOP 0006, ADR A09)

> [!NOTE]
> **2026-12-15 (issue #8).** Commit `45c8ffe` is not in the new repository, so the
> references of this plan cannot run. The steps now measure only the current code (SOP 0006,
> "Scenarios"). The plan and the results below stay as records.
>
> - `recovery-notify`: the lineage against the lookup of the attempt numbers, with a control.
>   The comparison with the reference is retired.
> - `recovery`: the closure only, the dead letters against the recoveries, with a control.
>   The cycle is retired: without the reference, it compares the lineage with itself.
> - `recovery-parts`: retired. Each part compares only with the reference. The row size of
>   `consumer_recoveries` is retired with it; "The parts alone" keeps its value.
> - `idempotent`: the cost of an idempotent append, with a new control. The place of the
>   check is retired, because it needs the reference. Run d (`idempotent-lookup`) replaced
>   the probe and the index write; the table insert is retired with them.
> - **Run of 2026-12-15:** `make bench-micro STEP=recovery,recovery-notify,idempotent` on the
>   workstation, at 0.5 CPU, host load 2 to 8, report
>   `.agents/benchmarks/micro/recovery-idempotent-2026-12-15a.json`. It ends with a report,
>   with no environment problem, in 58 minutes. It proves the mechanics only. Controls:
>   `recovery_notify` 1.01 and `recovery_close_100` 0.98 are valid; `recovery_close_1` 0.96,
>   `recovery_close_10` 1.08 and `idempotent_cost` 0.979 are not. No decision depends on it.
>   The report gives the commit `9441f13`, but the run used the code of the next commit, which
>   was not yet committed. A report now also records `dirty`.
> - **The other micro steps (2026-12-16):** `git grep` in `qa/` finds no step that reads an old
>   commit from git. Only `due-read` (RFC 0062) has an old design, and it reads it from
>   `qa/due-read-old.sql`, a copy of commit `1dd2da1`.

`make bench-micro STEP=recovery`, `STEP=recovery-notify` and `STEP=recovery-parts`. The
reference is the code of commit `45c8ffe`, installed in place of the changed routines,
trigger and indexes before each round of that design. The column `consumer_recoveries` is in
both designs. Limits, set before the run:

- **Cycle** (two publications, two confirmations of which the first assigns waiting work,
  two finalizations, for each call): the lineage over the reference, median ratio at most
  1.03 for each call. The control is from 0.98 to 1.02.
- **Closure** with 1, 10 and 100 confirmed events, the check alone: recorded, no limit. A
  closure is rare, and it is off the hot path.
- **The parts alone** (`recovery-parts`, added in review R1): the six unconfirmed indexes
  and the trigger, each against the reference, in the queue lifecycle. The limit of the
  cycle applies. The control is from 0.98 to 1.02.
- **Notification alone** (`recovery-notify`, added after runs a and b): the lineage over the
  reference, and with the lookup of the attempt numbers. Recorded against the cost of a
  publication and of a confirmation. The control is from 0.98 to 1.02.

### Idempotent events and the connection watcher (questions 4 and 7)

`make bench-micro STEP=idempotent,watcher`. The reference of the idempotent step is the code
of commit `45c8ffe`: its validation procedure, the trigger function that calls it, and its
single append. Limits, set before the run (2026-12-08):

- **Validity:** each comparison with a control is valid only when the control's median ratio
  is from 0.98 to 1.02. A run that is not valid decides nothing.
- **Where the check runs** (`idempotent_place_single`, `idempotent_place_batch`): an append
  that is not idempotent, single and in a batch of 100. Candidates: the reference, the flag
  from the validator cache with the check in the validation trigger (lineage), and a lookup of
  the contract in `log_insert` (`check_in_insert`). A candidate passes when its median ratio
  over the reference is at most 1.02, the band of the control: then the cost is not
  measurable. The cheapest candidate that passes is chosen.
- **The lookup of the root** (`idempotent_probe_<size>_<hit|miss>`): the probe alone, for a
  root of 1, 15 and 100 events. Candidates: the projection `aggregates` with the event table
  (as built), an index on the event table `(aggregate, root, event, event_id)`, and a table
  with one row for each idempotent event. Recorded, no limit. The write that each candidate
  adds counts too: `idempotent_index_write` (the index, on each append, limit 1.02 as above)
  and `idempotent_table_insert` (the table, one row for each idempotent append that is not
  skipped). A candidate with a write on each append that fails the limit is rejected.
- **An idempotent append** (`idempotent_cost`): a hit, a miss on a new root, and a miss on a
  root of 15 events, against an append that is not idempotent. Recorded, no limit: the
  property is opt-in.
- **The idle scan** (`watcher_scan_<n>`, n = 10, 100, 1000 online consumers, in groups of 10,
  each with 3 offline rows): one read of the activity (lineage) against a lookup for each
  consumer. The cheaper design at 1000 consumers is chosen. Recorded, no limit.
- **The run log** (`watcher_cleanup`): pg_cron's insert and update of a run row, with a delete
  in each run, with a delete in each 60 runs, and without the run log (`cron.log_run` off).
  Recorded, no limit. `cron.log_run` is a setting of the server for all jobs, and the index
  builder reads the run log (RFC 0031), so that design is measured but cannot be chosen.
- **A whole idle run** at 1000 consumers (`watcher_run_1000`): recorded, against one second of
  one core.
- The interval: only 1 second is considered (the developer's answer). The cost of a run gives
  its share of the CPU at that interval.

### Rerun of the comparisons that were not valid (run d)

`make bench-micro STEP=idempotent-lookup,watcher-idle`. Runs b and c gave no valid result for
the probe at 1 event, the index write, and the scan at 10 and 100 consumers. In those steps the
order of the designs turned in a cycle, so the control always ran after the same design (the
table, the index, or the lookup). The new steps use a balanced order (a Williams design): each
design runs after each other design equally often. Rounds are 300 to 500 ms, with a pause of
0.3 s before each, and a checkpoint after each change of an index. Limits, set before the run
(2026-12-08):

- **Validity:** as above, each comparison with a control is valid only when the control's
  median ratio is from 0.98 to 1.02.
- **A whole idempotent append** (`idempotent_full_<size>_<hit|miss>`, size 1, 15 and 100): an
  append of an idempotent event, with the probe and the write of each candidate. (a) the
  projection `aggregates` (as built); (b) the index on the event table, which also exists for
  the append; (c) the table, with a row written when the append is not skipped. The control is
  (a). A miss appends to a new root of each size each time; a hit appends to one root that has
  the event first.
- **The probe alone** (`idempotent_lookup_probe_<size>_<hit|miss>`): as in run b, with a
  control.
- **The index write** (`idempotent_lookup_index_write`): an append that is not idempotent,
  without and with the index, with a control. Limit 1.02, as above.
- **Decision for the lookup:** the size of 15 events decides (the developer: an aggregate is a
  workflow of 8 to 15 event types). A candidate replaces (a) only when its whole append at 15
  events costs less for a hit and for a miss, with the p75 of its ratio over (a) below 1.0. The
  index must also pass its write limit of 1.02. The table copies the root out of the log, so
  the developer must approve it first (the root stays in the log).
- **The idle scan** (`watcher_idle_scan_<n>`, n = 10 and 100): the scan against a lookup for
  each consumer, with a control, as above. The cheaper design is kept at 1000 consumers, so a
  result at 10 and 100 only confirms it or shows that the choice must change.
- **The interval** (`watcher_idle_interval_<n>`, n = 100 and 1000): the job runs on its own for
  windows of 20 s at 1 second, at 2 seconds, and paused, in a balanced order, 6 times each.
  The CPU of the database container (`cpu.stat`) in a window, less that of the paused window
  next to it, divided by the length of the window, is the CPU share of the job, in one core.
  It includes pg_cron, its run log, and the new process of each run. A share is valid only
  when its p25 is above zero. The in-database time of one run (`connections_watch` alone) is
  recorded too. The interval stays at 1 second unless its share at 1000 consumers is more
  than 1 % of one core.

### The connection watcher as a loop (run e)

`make bench-micro STEP=watcher-loop`. Run d showed that almost all the CPU of the job is the
new process of pg_cron for each run (9 to 13 ms), and that a round costs only 0.1 to 1 ms. The
loop: the job starts one run each minute (`* * * * *`), and the run does a round each interval
until second 59 of the minute (lineage 0180, 0181). The reference is the job of run d: one run
for each round, at an interval of pg_cron, with the code of review W3. The benchmark installs
that code under another name, and changes the command of the job. Limits and rule, set before
the run (2026-12-09):

- **The CPU share** (`watcher_loop_share_<n>`, n = 100 and 1000 stand-in consumers, as in run
  d): states paused, a second paused state as the control, the job of run d at 1 and at 2
  seconds, and the loop at 1 and at 2 seconds. One window of 55 s each minute, from second 58
  to second 53 of the next minute, so a loop run, with the start of its process, is in its
  window. A Williams order of 6 rows, after one row of warm-up. The share of a state is the
  CPU of the database container in its window less that of the paused window of the same row,
  divided by the window, in one core.
- **Validity:** the run is valid at a size when the median share of the control is from
  -0.10 % to +0.10 % of one core.
- **The delay after a crash** (`watcher_loop_delay_<design>`, 1000 consumers, interval 1 s): a
  real connection holds unconfirmed work in a quiet group of its own. The client ends it with
  `pg_terminate_backend`, at a planned second of the minute. The delay is the time from the
  end to the recovery, which the client reads each 10 ms. Each minute has 19 closures at 3 s
  steps from a random phase, and one in the last 1.5 s of the minute. The job of run d gets 6
  minutes, 3 before and 3 after the loop, and the loop gets 6. The gap from the end of one
  loop run to the start of the next comes from the run log (`watcher_loop_end_gap`). Recorded:
  the median, the p90 and the maximum.
- **Decision for the design:** the loop replaces the job of run d when, at 1000 consumers and
  at the same interval, the p75 of its share is below the p25 of the share of the job of run
  d. The loop must also keep the delay: at 1 second, its median delay at most 0.2 s more than
  that of the job of run d, and its maximum delay at most 3 s, the limit of the chaos test
  (3 intervals).
- **Decision for the interval:** with the chosen design, 1 second when its median share at
  1000 consumers is at most 1 % of one core, the limit of run d. Otherwise 2 seconds.

### The transaction lock of the watcher (review L2)

`make bench-micro STEP=watcher-xact`. Review L2 changes the lock of the looping watcher from a
session lock to a transaction lock (lineage 0180). An idle round with the session lock of review
L1 makes 2 unlocks and 2 try-locks around its two COMMITs, and has a block around its sleep.
With the transaction lock, it makes 2 try-locks and no unlock, and has no block around the
sleep. The step measures, in one session with the job paused, in a balanced order of the
session lock, a second session lock as the control, and the transaction lock:

- **The part** (`watcher_xact_part`): the lock work and the two COMMITs of an idle round, 20,000
  rounds in each measure.
- **The round** (`watcher_xact_round`): a whole idle round with the scan in its block and a sleep
  of zero, 5000 rounds in each measure.

Limits and rule, set before the run (2026-12-09):

- **Validity:** a comparison is valid when the median ratio of the control is from 0.98 to 1.02.
- **Expected:** the transaction lock costs the same or less: its median ratio over the session
  lock is at most 1.02 in the part and in the round.
- **Decision:** the transaction lock is chosen for its correctness (review L2). A valid ratio
  above 1.02 is recorded as a cost, and the developer decides.

### The attempt checkpoint (option E2, question 5)

`make bench-micro STEP=attempt-checkpoint`. E2 is not built, so two stand-in shapes measure
its cost in the queue lifecycle: a publication, the confirmation, the checkpoint, and the
finalization. Each round is one transaction of `operations` items, with no ROLLBACK.

- **Shapes, in a balanced order:**
  - `none`: no checkpoint. The reference. `control`: `none` again.
  - `append`: one client event `qa-micro-attempt` with the event ID, the group, the
    consumer and the attempt. No projection.
  - `project`: one event that a QA trigger projects into a column of the queue row, with the
    checks of `on_event_progressed`. The column has no index, so a built E2 can cost more.
- **Trigger cost (part b):** items with no checkpoint, without the trigger, with it, and a
  control.

Rules, set before the run (2026-12-11):

- **Validity:** a comparison is valid when the median ratio of its control is from 0.98 to
  1.02. Part a and the confirmation times use the control of part a. Part b uses its own.
- **Comparison:** the shapes are compared by the time of a whole item over `none`, as the
  median with p25–p75, inside one run. A shape is cheaper only when the p75 of its ratio is
  below the p25 of the other. If the ranges overlap, the shapes are equally fit.
- **Upper limit:** a shape is removed when its added time for each item (its median minus the
  median of `none`) is above the median time of one confirmation in the same run. Source:
  option E expects "about the cost of a confirmation", and a confirmation is the same kind
  of append on the same path.
- **Checkpoint against a confirmation:** the timer ratio of each round is recorded. It counts
  only when it agrees with the item difference within 20 %. If not, only the item time
  counts.
- **Trigger cost:** recorded. A median ratio above 1.02 is a cost for all items, and the
  developer decides on the `project` shape.
- **Size rule:** `operations` is the smallest multiple of 300, at least 600, that makes a
  `none` round take 1.0 s or more on the benchmark host. The smoke run sets it, and the value
  is recorded here before the first measured run. Set 2026-12-11 by the smoke on sds-01:
  600. A `none` round took 5.4 s (median), more than 1.0 s, so the minimum stays.
- **Runs:** at most 3 measured runs. The first valid run decides. Each run gets a row,
  also when it is not valid.
- **Not measured:** the commit and the round trip of each checkpoint, the `_with_retry`
  wrapper, the read of the record for an attempt above 1, and contention on the aggregate
  lock (RFC 0031). No capacity run until E2 is built (ADR A09).

#### Runs a and b (2026-12-11)

Both on sds-01 at 0.5 CPU, `operations` 600, `max_connections` 100. The step block, `sql/`,
`lineage/`, `src/` and the `Dockerfile` are the same from `5b78905` to `cacab1e`.

| Run | Report, commit                                         | Start load (1 / 5 min) | `none` round | Part a: control (p25–p75) | Part b: control | Valid       |
| --- | ------------------------------------------------------ | ---------------------- | ------------ | ------------------------- | --------------- | ----------- |
| a   | `micro/attempt-checkpoint-2026-12-11a.json`, `ca7d393` | 1.63 / 3.59            | 5.10 s       | 1.0225 (0.976–1.063)      | 0.983           | part b only |
| b   | `micro/attempt-checkpoint-2026-12-11b.json`, `cacab1e` | 2.70 / 3.87            | 5.12 s       | 0.976 (0.948–1.021)       | 0.986           | part b only |

- **Part a is not valid in both runs.** These ratios are not evidence: `append` 1.128
  (1.060–1.204) and 1.089 (1.059–1.159); `project` 1.127 (1.070–1.188) and 1.092
  (1.050–1.160). The median of each shape is above the p75 of the control in both runs. A
  shape passes the upper limit only above a ratio of about 1.33.
- **Confirmation:** `none` 2695 µs and 2887 µs; control 1.037 and 0.912.
- **Timer rule:** the report has no raw checkpoint time. It is the timer ratio times the
  confirmation median of the shape. Against the item difference: run a, `append` 754 against
  983 µs (23 % apart, not within 20 %), `project` 1046 against 981 µs (6 %); run b,
  `append` 785 against 823 µs (5 %), `project` 1043 against 950 µs (9 %).
- **Part b is valid in both runs:** with the trigger over without it 0.997 (a) and 0.995 (b),
  p25–p75 about 0.94 to 1.04. No trigger cost is found.
- **Facts:** 27,000 events and rows for each stand-in, one more log row for each item (3 to
  4), 382 bytes for a checkpoint row and 348 for a confirmation.
- **Spread:** the controls fall on both sides (1.0225 and 0.976). There is no effect of the
  position in the round or of the design before. About 8 to 10 % of the rounds are more than
  15 % slower than the median. Probable causes, not measured: the quota of 0.5 CPU, and
  autovacuum and the pg_cron jobs, which the step does not stop.
- **Deviation:** the start gate was the sds-01 gate of 2026-12-11 (1-minute load below 8),
  not the adapter default of 1.0. Run b started 9 s after another benchmark ended.

#### Method 2 and run c (set 2026-12-12, before the smoke)

- **Change:** `CPU=4`, all other things the same. Source: the dead-letter step (RFC 0053) had
  controls of 0.997 to 1.002 at `CPU=4`, and a wide spread at 0.5 CPU. That step only reads,
  so the effect on this step is not proven. Times at `CPU=4` have no quota pauses; the ratios
  are the result. The developer did not approve `CPU=4` for this step. It applies by the
  developer's rule of 2026-12-11 (no answer in 30 minutes: the recommendation), and the
  developer can change it.
- **Start gate:** the 1-minute and 5-minute load of sds-01 below 1.0, and no other benchmark
  on sds-01.
- **Smoke, proof and not evidence:**
  `node .agents/qa/swarm.js micro attempt-checkpoint attempt-checkpoint-2026-12-12-smoke2 --cpu 4`.
  Run c starts only when: no error and the counts are correct; `operations` stays 600 by the
  size rule (a `none` round of 1.0 s or more), else the next multiple of 300 is set here
  first; the control median of part a and of part b is from 0.98 to 1.02; and the control
  p25–p75 of part a is inside 0.97 to 1.03. If the gate fails, the method gets no more changes,
  run c does not start, and the developer decides.
- **Run c:**
  `node .agents/qa/swarm.js micro attempt-checkpoint attempt-checkpoint-2026-12-12c --cpu 4`.
  It is the last run. The band and the other rules do not change.
- **If run c is not valid:** the benchmark decides nothing in part a. The developer can
  answer question 5 on part b, the facts and the costs that were not measured.
- **Not measured, more:** at `CPU=4`, the background work of a checkpoint row (WAL,
  autovacuum) runs on other cores.

#### Result of smoke 2 (2026-12-12)

The gate failed: the control p25–p75 of part a was 0.96 to 1.04, against the limit 0.97 to
1.03. By the rule of method 2, run c did not start, and the developer decides.

#### Method 3 and run c (set 2026-12-12, before smoke 3)

- **Decision:** the developer permitted method 3 on 2026-12-12 (RFC 0061, question M14).
- **Change:** the reserved CPUs of sds-01 (RFC 0061): `CPUSET=4-6`,
  `CGROUP_PARENT=bench.slice`, no CPU quota, no swap, and no health check after the start.
  All other things are the same as in method 2.
- **Start gate:** the load gate of the adapter at 8, as a check of headroom only, and no
  problem in the `environment` block of the report (RFC 0061). The adapter refuses a run
  while another benchmark container is on sds-01.
- **Smoke 3, proof and not evidence.** It is also acceptance run 2 of RFC 0061:

  ```sh
  node .agents/qa/swarm.js micro attempt-checkpoint attempt-checkpoint-2026-12-12-smoke3 \
    --cpuset 4-6 --cgroup-parent bench.slice --max-load 8
  ```

- **Gate of smoke 3:** the same numbers as method 2. No error and the counts are correct;
  the control median of part a and of part b is from 0.98 to 1.02; and the control p25–p75
  of part a is inside 0.97 to 1.03. Also, `operations` stays 600 by the size rule (a `none`
  round of 1.0 s or more); else the next multiple of 300 that gives 1.0 s is set here first,
  and smoke 3 runs one more time with it, in the same state. That second smoke is the last.
- **Run c**, only when smoke 3 passes its gate, and in the state of smoke 3 (the target
  state). The second state of RFC 0061 does not apply to this step: a second run of the
  acceptance step in that state is a record of RFC 0061 only. It is not a smoke of this
  RFC, and run c does not follow it:

  ```sh
  node .agents/qa/swarm.js micro attempt-checkpoint attempt-checkpoint-2026-12-12c \
    --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --timeout 45 --deadline 55
  ```

- It is the last run. If the gate fails, the benchmark decides nothing in part a. The
  developer can answer question 5 on part b, the facts and the costs that were not
  measured.

#### Result of smoke 3 (2026-12-12)

The gate passed. This result is recorded after run c; the times of the two reports give the
order (smoke 3 ended at 18:59, run c started at 19:57, both at commit `14acc38` with the
same image). Report `micro/attempt-checkpoint-2026-12-12-smoke3.json`: no error, 27,000
events and rows for each stand-in, no problem in the `environment` block. The control of
part a was 0.998 (p25–p75 0.981–1.014), and the control of part b 1.007. A `none` round took
1.30 s, so `operations` stays 600.

#### Run c (2026-12-12): the result

On sds-01 in the target state of RFC 0061: CPUs 4-6 in `bench.slice`, no CPU quota, 1 GiB,
no swap. `operations` 600, `max_connections` 100. The step code is the same from `5b78905`
to `14acc38`. `sql/`, `lineage/`, `src/`, `migrations/` and the `Dockerfile` did not change.
Only the start of the container and the environment record changed (RFC 0061).

| Run | Report, commit                                         | Start load (1 / 5 min) | `none` round | Part a: control (p25–p75) | Part b: control | Valid |
| --- | ------------------------------------------------------ | ---------------------- | ------------ | ------------------------- | --------------- | ----- |
| c   | `micro/attempt-checkpoint-2026-12-12c.json`, `14acc38` | 2.80 / 3.32            | 1.30 s       | 1.001 (0.979–1.024)       | 0.998           | yes   |

Run c is the first valid run and the last run, so it decides. Values are medians, with the
p25–p75 of the ratios.

| Measure                                       | `none`  | `append`            | `project`           |
| --------------------------------------------- | ------- | ------------------- | ------------------- |
| Time of a whole item                          | 2170 µs | 2376 µs             | 2432 µs             |
| Item over `none`                              |         | 1.094 (1.077–1.106) | 1.115 (1.090–1.140) |
| Added time for each item                      |         | 206 µs              | 262 µs              |
| Added time over one confirmation (729 µs)     |         | 0.28                | 0.36                |
| Timer: the checkpoint over the confirmation   |         | 0.272 (0.269–0.277) | 0.350 (0.345–0.353) |
| Timer against the item difference             |         | 200 µs, 3 % apart   | 256 µs, 2 % apart   |
| Confirmation time over `none` (control 1.000) | 729 µs  | 1.005               | 1.002               |

- **Upper limit:** no shape is removed. A checkpoint adds 206 µs or 262 µs, less than one
  confirmation of 729 µs (`none`).
- **Comparison:** the ranges overlap (`append` p75 1.106, `project` p25 1.090), so the
  shapes are equally fit. The projection is not a measured cost.
- **Checkpoint against a confirmation:** the timer agrees with the item difference within
  20 %, so it counts. A checkpoint costs 0.27 to 0.35 of a confirmation, not "about the cost
  of a confirmation". The confirmation time is the whole call: its event, its projection,
  and the assignment of waiting work with the closed-connection check. No work waited.
- **For each item:** 9 % (`append`) or 11 % (`project`) more server time.
- **Trigger cost (part b):** with the trigger over without it 1.007 (0.988–1.019). It is not
  above 1.02, so no cost for items with no checkpoint is found.
- **Facts:** 27,000 events and rows for each stand-in, one more log row for each item (3 to
  4), 382 bytes for a checkpoint row and 348 for a confirmation.
- **Environment:** no quota pause, the CPU list in effect was 4-6 at the start and the end,
  and the report has no problem. The CPUs 4-6 were busy for 434 s; the database used
  433.5 s. The database reached its memory limit of 1 GiB (2599 limit events, 63,376
  file refaults). It waited 0.8 s for I/O and 0.04 s for memory in 523 s, so the limit had
  a small effect on the times.
- **Microseconds** belong to this host and this state. Do not compare them with runs a and
  b, or with results of another machine. The ratios are the result.
- **Not measured**, as before: the commit and the round trip of each checkpoint, the
  `_with_retry` wrapper, the read of the record for an attempt above 1, contention on the
  aggregate lock, and the background work of a checkpoint row, which runs on other CPUs
  here. A built E2 can cost more: the `project` column has no index and no entry point.
- **No more runs.** The run budget of this step is used. No overall run until E2 is built
  (ADR A09).

### Idempotent hit ratio on reserved CPUs (2026-12-22, set before the run)

Backlog item `idempotent-hit-ratio`, issue #27. The rules below are set before the first run
on sds-01 (SOP 0006). The run uses the step `idempotent` at the current code, on the CPU
list `4,12` with no quota, in a reserved session (SOP 0019).

**Facts from the report of 2026-12-15** (`recovery-idempotent-2026-12-15a.json`):

- The ratio of 5.44 is a ramp, not a level. The hit rises in each of the 40 rounds, from
  1,958 to 7,805 µs. The other designs are flat:

  | Design         | Median of rounds 1 to 10 (µs) | Median of rounds 31 to 40 (µs) | Quotient |
  | -------------- | ----------------------------- | ------------------------------ | -------- |
  | plain          | 857                           | 830                            | 0.97     |
  | control        | 835                           | 863                            | 1.03     |
  | miss, new root | 1,378                         | 1,352                          | 0.98     |
  | miss, 15       | 1,469                         | 1,462                          | 1.00     |
  | hit            | 2,459                         | 6,961                          | 2.83     |

- The host load fell from 7.65 to 2.2 while the hit rose, and the designs ran in a balanced
  order. Thus the load and the quota do not explain the ramp. In run b the hit was flat.
- Three ratios moved, not one. The two misses went from 0.99 and 1.10 (run b) to 1.62 and
  1.73: a flat extra cost of about 530 to 630 µs for each idempotent append.
- A run at `45c8ffe` is not possible: the commit is not in this repository, and SOP 0006,
  "Scenarios", does not rebuild old code. Each file on the append path has only the first
  commit `a11c4ec`. Thus a regression in the code cannot get a commit below `a11c4ec`.
- The harness changed with issue #8 (`454b970`): the old harness replaced the trigger function
  and the entry procedures, and built and dropped an index on `log`, in each round. Now no
  statement resets a cached plan. On 2026-12-15 the step also ran after `recovery` and
  `recovery-notify` in one database.
- Candidate cause, from the code only, not measured: `aggregate_root_event_id` joins the
  partitioned `aggregates` with `log`. A flat planning cost for each call, and a part that
  grows with the rolled-back rows at the end of `log_pkey`, fit the numbers. A hit calls the
  probe two times.

**Validity of a run:**

- V1: the report has no failed status and no environment problem, the label is `reserved`
  at the start and the end, the CPU list in effect is `4,12`, and the start gate passed.
- V2: the commit of the report is the commit of these rules, the tree is clean, and the
  receipt shows `system.slice` on `0-3,8-11` before and after the run.
- V3: `control_over_plain_median` is from 0.98 to 1.02 (SOP 0006).
- V4, the drift rule: for each design, Q is the median of rounds 31 to 40 divided by the
  median of rounds 1 to 10. Steady is 0.80 to 1.25. A drift is 1.5 or more. A value between
  them is not clear.
- At most one rerun of a run that fails V1 to V3, or that is not clear in V4. After two such
  runs, the item stops.

**What the record gives:** the three ratios over the plain append, with p25 to p75, each
against run b (0.56, 0.99 and 1.10), and the hit ratio of rounds 1 to 10 and of rounds 31 to
40.

- The hit is cheaper than a plain append when the p75 of `hit_over_plain` is below 1.0.
- A flat extra cost is present when `miss_new_over_plain_median` is above 1.25.

**Branches, all at the current code:**

| Result of R1 (`idempotent` alone, no quota)    | Next                                                                                                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Valid, no drift, hit cheaper, no flat cost     | R2: the same with a quota of 0.5 CPU. If clean, R3: `recovery,recovery-notify,idempotent`. If clean, the cause is the host of 2026-12-15, by exclusion. V4 judges R2, R3 |
| The hit drifts, with a valid control           | The host, the quota and the earlier steps are excluded. Run `idempotent-lookup`, then the harness variant if necessary                                                   |
| No drift, but a flat cost or a hit not cheaper | Run `idempotent-lookup`, then the harness variant if necessary                                                                                                           |

- `idempotent-lookup` gives the probe alone and the whole append at 15 events, each with a
  control, divided by the plain append of the same report. A probe above 0.5 of a plain
  append puts the cost in the probe itself.
- The harness variant needs its own commit with `make check`, and its rules here, before its
  run.
- Names: `idempotent-reserved-2026-12-22a`, `idempotent-quota-2026-12-22a`,
  `idempotent-lookup-reserved-2026-12-22a`. Timeouts: 45 minutes for R1 and R2, 75 minutes
  for `idempotent-lookup` and R3.

#### R1 and the first lookup run (2026-12-22)

- **R1:** `idempotent-reserved-2026-12-22a.json`, commit `dcca694`, sds-01, CPU list `4,12`,
  no quota, `reserved` at the start and the end, no environment problem, start gate passed.
  V1 to V3 hold: the control is 1.011 (p25 to p75 0.984 to 1.027).
- **V4 fails for the hit.** Q is 11.10 for the hit, 1.40 and 1.39 for the two misses, and 1.01
  and 1.00 for the plain append and the control. The rounds show a step, not a ramp from the
  start: rounds 1 to 23 of the hit are 105 to 114 µs, and from round 24 the hit is 908 µs and
  rises by about 25 µs in each round to 1,352 µs. From round 23, both misses go up by about
  85 µs and stay flat. The plain append does not change.
- **Ratios of R1:** hit over plain 0.58 (p25 to p75 0.55 to 5.41), the miss on a new root 1.14
  (1.12 to 1.54), the miss on a root of 15 events 1.22 (1.18 to 1.64). Before the step, the hit
  is 0.55 of a plain append, as in run b (0.56). The median of 0.58 comes from where the step
  falls (round 24 of 40): after the step, the hit is about 5.7 times a plain append.
- **Branch:** the hit drifts with a valid control, so the host, the quota and the earlier steps
  are excluded. The next run is `idempotent-lookup`.
- **The first `idempotent-lookup` run failed** in 10 s
  (`idempotent-lookup-reserved-2026-12-22a.json`, status `failed`): the step looks for the end
  of the probe block in `contract_validate_trigger`, and that block changed when the skip got
  the check of the contract row. This is a defect of the harness (SOP 0005, "Defects"). The
  fix changes the anchor to the new end of the block.

#### Diagnostic variant of the step `idempotent` (set before its run)

The step records, with no change to the timed rounds:

- the counters of autovacuum (`autovacuum_count`, `autoanalyze_count`, `n_dead_tup`) of `log`
  and of the partition of `aggregates` of the aggregate, after each round;
- `EXPLAIN (ANALYZE, BUFFERS)` of the probe query for the hit root and for a new root, before
  round 1 and after the last round;
- three hit rounds after the last round: one again as it is, one with
  `plan_cache_mode = force_generic_plan`, and one after `VACUUM ANALYZE` of `log` and
  `aggregates`.

Reading, set before the run:

- **Statistics:** if a counter of the partition rises in the round of the step of the hit
  (one round more or less), and the plan of the probe changes between the two plans, the step
  is a new plan after an automatic vacuum or analyze of the partition. `log` has autovacuum off
  in the step; the partition does not.
- **Rolled-back rows:** if the hit round after `VACUUM ANALYZE` is within 25 % of the median of
  the hit rounds 1 to 5, the rise after the step is an effect of the rolled-back rows of the
  method.
- **Plan cache:** if the hit round with the generic plan is within 25 % of the median of the
  hit rounds 1 to 5, and the round as it is is not, the cached plan is the cause.
- The run is valid with V1 to V3. V4 is recorded, not judged: this run is a diagnosis.
- Name: `idempotent-diagnostic-reserved-2026-12-22a`. Timeout: 45 minutes.

#### Result of the idempotent hit ratio (2026-12-22)

Runs at commit `4a7384a`, sds-01, CPU list `4,12`, no quota, `reserved` at the start and the
end, no environment problem, no memory limit event (peak 0.63 GiB of 1 GiB).

- **The diagnostic run** (`idempotent-diagnostic-reserved-2026-12-22a.json`, 3.6 minutes)
  repeats R1: control 0.993, the hit 106 to 112 µs in rounds 1 to 22, then 896 µs in round 23
  and a rise to 1,346 µs; both misses up by about 85 µs from round 23. Q of the hit is 11.23.
- **Counters** (the report counts rounds from 0; here they count from 1): `log` had no
  autovacuum (it is off in the step), and its dead rows grew by about 8,200 in each round. The
  partition of the aggregate had an autovacuum in rounds 6, 23 and 33, with 4,100, 4,100 and
  2,050 dead rows left after it, and no autoanalyze. At the first autovacuum, `n_live_tup` went
  from 131,732 to 131,705; at the second, from 131,705 to 80,182. The hit steps in round 23,
  the round of the second autovacuum.
- **Plans of the probe:** the same plan before and after the rounds (an index-only scan of the
  partition key and an index scan of `log_pkey`), with 0.02 ms of execution. The planning time
  rose from 0.21 to 1.13 ms (hit root) and from 0.10 to 0.87 ms (new root), and the planning
  buffers from 86 to 1,428 (hit root) and from 8 to 1,385 (new root). After `VACUUM ANALYZE`,
  the planning took 0.11 ms and 10 buffers.
- **Hit rounds after the last round:** 1,297 µs as it is, 135 µs with a generic plan, and
  268 µs after `VACUUM ANALYZE`. The median of hit rounds 1 to 5 is 107 µs.
- **`idempotent-lookup`** (`idempotent-lookup-reserved-2026-12-22b.json`, 29 minutes, all
  controls 0.985 to 1.004): the probe alone takes 11 µs (hit) and 23 µs (miss) at 15 events,
  0.06 and 0.12 of a plain append (196 µs). The whole append at 15 events: hit 120 µs (0.61),
  miss 240 µs (1.22). The rounds of this step do not drift.

**The rules of `dcca694`, as written:**

- **Cheaper:** the hit is cheaper than a plain append when the p75 of `hit_over_plain` is
  below 1.0. The p75 is 5.41 (R1) and 5.45 (the diagnostic run). Thus the rule does not show
  that the hit is cheaper.
- **Flat extra cost:** present when `miss_new_over_plain_median` is above 1.25. It is 1.14, so
  by the rule no flat cost is present. After the step, the miss on a new root is 1.55 of a
  plain append.

**The rules of the diagnostic variant, as written:**

- Statistics: the partition counter rose in the round of the step, but the plan shape did not
  change. Not met.
- Rolled-back rows: the hit after `VACUUM ANALYZE` is 268 µs, 2.5 times the median of rounds
  1 to 5. Not met.
- Plan cache: the hit with a generic plan is 135 µs, 1.26 times the median of rounds 1 to 5,
  against a limit of 1.25. Not met, by 0.01.

**Ratio on reserved CPUs with a valid control, in two states:**

- **Cached plan:** a hit takes 0.55 of a plain append before the step (R1), and 0.61 in the
  whole append of `idempotent-lookup`, with valid controls. Run b had 0.56.
- **A plan in each call, with no dead entries:** one hit round after `VACUUM ANALYZE` took
  268 µs, 1.37 of the plain median of 196 µs. That round has no control.

**Cause of the step on 2026-12-22 (Claude Code, from the evidence above; no rule confirmed it
alone):** an effect of the method. The step makes 2,050 appends in each round and rolls them
back, with autovacuum off on `log`. After the second autovacuum of the partition, the probe of
the trigger is planned again in each call, and the planning time grows with the dead entries
that the rolled-back appends leave in `log_pkey`. The execution of the probe does not change.
The plain append has no probe, so its time did not change.

**Cause of the ratio of 5.44 of 2026-12-15:** not tested. A candidate: on 2026-12-22 the
autovacuums of the partition came about 46, 118 and 160 s after the first round. On
2026-12-15 a round took about 22 s at 0.5 CPU, so 118 s fell in the 5 warm-up rounds, and each
timed round was after the step.

**Regression:** none in this repository. No commit changed the append path after `a11c4ec`.
Run b could not show the state of a plan in each call, so the time before `a11c4ec` is not
known. `idempotent-lookup` and the harness of run b do not reach that state either: they
vacuum or replace the functions between the designs.

**A finding of the system, apart from the method:** the probe can be planned in each call.
After `VACUUM ANALYZE`, with no dead entries, a hit still took 268 µs, against 107 µs before
the step and 135 µs with a generic plan. The misses also changed in the same round: the miss on
a new root from 222 to 305 µs (1.12 to 1.55 of a plain append), and the miss on a root of 15
events from 233 to 323 µs. The backlog item `idempotent-probe-planning` holds it.

**Cost:** process time about 37 minutes of runs (R1 3.7 minutes, the failed lookup run
0.6 minutes, the diagnostic run 3.6 minutes, the lookup run 29 minutes), two runs of
`make check` (736 s and 747 s), and the adapter stage `images` (0.6 minutes, 2 runs). AI work:
unknown for the implementation; the plan used about 200k tokens.

#### Plan of the idempotent probe (2026-12-22)

The review of the build of RFC 0056 found the cause of a timeout of the `schedule-skip` step.
The cause is in main: the plan of `aggregate_root_event_id`.

- **Mechanism:** after five calls, the plan cache of a session can keep a generic plan. The
  generic plan does not know the aggregate, so it estimates the rows of the root over all
  partitions. The micro steps `closed-check` and `live-waiting` publish each event on root
  `1`, so one root of an aggregate has many events. Then the estimate is large. With
  `LIMIT 1`, the planner selects a merge join that reads `log` in ID order from its start.
- **Source of the times:** the reviewer of the NUMERIC build measured them on PostgreSQL 18.6.
  A call took 0.15 ms with the custom plan and 45 ms with the generic plan. The record is in
  RFC 0056. The use of temporary
  tables and the 60,000 events on one root come from the report of the reviewer. They have no
  other record.
- **Risk:** this plan is also a risk of production. Each session can get it after its fifth
  idempotent append.
- **Decision (Claude Code, a defect fix by SOP 0005, "Defects"):** the probe reads the event
  name with a scalar subquery, not with a join. The plan then has no join, and the log is read
  only by its key. The function keeps its attributes.
- **Test:** `tests/pgtap/idempotent-probe-plan.sql` seeds 60,000 events on one root of another
  aggregate, and forces the generic plan. It proves that the plan has no join, that each read
  of the log has an index condition, and that a hit and a miss give the right result. With
  the join of before, the tests of the join and of the index condition failed.
- **Observation:** with the default `plan_cache_mode` and a root of 60,000 events in another
  aggregate, the new body kept custom plans. The cost of the generic plan was 1,663, against
  108 for the custom plan. Thus the function can be planned again in each call. With no large
  root, it changed to generic plans after 5 calls. The result is correct and the execution is
  fast. Source: the review of ecae3c4, with prepared statements of the two bodies on the
  development database, 10 calls each, and 2,000 roots of 10 events in the aggregate of the
  probe. Not measured through the function, and no timing.
- **Run on the workstation** (`idempotent-probe-scalar-workstation-2026-12-22.json`, steps
  `idempotent` and `idempotent-lookup`, 0.5 CPU, label `shared`, a host load of 7 to 12, a tree
  with changes of other work, 76 minutes):
  - `idempotent`: the hit takes 0.53 of a plain append (p25 0.49, p75 0.58). Q of each design
    is 0.94 to 1.10, so the rounds show no step. The partition had 7 autovacuums, and its
    `n_live_tup` decreased from 131,732 to 72,316. Before the fix, the hit stepped after the
    second autovacuum. The control is 0.971, not in the range 0.98 to 1.02. Thus the ratio is
    not valid evidence. The record is only that the rounds show no step.
  - The hit rounds after the last round: 591 µs as is, 425 µs with a generic plan, and 499 µs
    after `VACUUM ANALYZE`, against a median of 494 µs. The planning time of the probe stays
    0.12 to 0.32 ms.
  - `idempotent-lookup`: 11 controls are 0.989 to 1.015. Two controls are not in the range
    0.98 to 1.02: the probe of a miss on a root of 15 events (0.976), and the probe of a hit on
    a root of 100 events (1.0205). These two comparisons are not valid.
  - The probe alone takes 33 to 34 µs for a hit, and for a miss on a root of 1 event. A miss
    takes 81 µs on a root of 15 events and 358 µs on a root of 100 events, because it reads
    the name of each event of the root.
- **Run on reserved CPUs** (`idempotent-33-reserved-2026-12-22a.json`, receipt
  `6cae9d3c`, sds-01, only the step `idempotent`, commit `1bf35b7`, a clean tree, the pair
  `6,14` of `bench.slice` with no quota, 1 GiB, 3.1 minutes from the start to the end in the
  receipt):
  - **Differences from V1 and V2 as written:** the run used the pair `6,14`, because the full
    micro run used `4,12` (SOP 0019, "Runs at the same time"). It used the commit `1bf35b7`,
    because the run needs the fix. The receipt shows `system.slice` on `0-3,8-11` before and
    after the run.
  - **Neighbors:** the receipt has the label "with neighbors". The full micro run of RFC 0070
    used the pair `4,12` during the whole run. A capacity run on the pair `5,13` started its
    database at 17:04:29.9, about 41 s after the start of the benchmark. Thus about the first
    5 timed rounds had one neighbor, and the other rounds had two. The runs share the L3
    cache, the memory bandwidth, the frequency of the package, the disk and the Docker daemon.
  - **Host:** the package temperature was 79 °C before and after the run. The package had 271
    thermal throttle events during the run.
  - **Validity (V1 to V3):**
    - The label is `reserved` at the start and the end.
    - The report has no environment problem.
    - The start gate passed on the first try, with a share of 0 on `6,14`. The load gate does
      not apply with neighbors.
    - The run had no memory limit event and no OOM kill.
    - The control is 1.006 (p25 0.981, p75 1.048), in the range 0.98 to 1.02.
  - **Drift (V4):** Q of each design is 0.99 to 1.03, so each design is steady. The partition
    of the aggregate had 3 autovacuums. The first came in round 6 with 1 autoanalyze. At the
    second, in round 23, `n_live_tup` decreased from 131,732 to 80,154, as in R1. The report
    counts the rounds from 0, so it gives 5 and 22. The hit had no step: 109 to 132 µs in all
    40 rounds.
  - **Ratios:** the hit takes 0.56 of a plain append (p25 0.54, p75 0.59). The p75 is below
    1.0, so by the rule of 2026-12-22 the hit is cheaper than a plain append. The miss on a new
    root takes 1.11 (p75 1.14), and the miss on a root of 15 events takes 1.21. The plain
    append took a median of 207 µs, and the hit 117 µs.
  - **The hit rounds after the last round:** 117 µs as is, 104 µs with a generic plan, and
    114 µs after `VACUUM ANALYZE`. The planning time is 0.06 to 0.13 ms over the five plans,
    and 0.07 to 0.13 ms for the hit root.
  - **Result:** `Done when` of the item `idempotent-probe-planning` is met: on reserved CPUs
    with a valid control, the hit has no step in its rounds. Before the fix, the hit stepped
    after the second autovacuum (R1 of 2026-12-22).
  - **The decision point on the custom plans:** this run does not show the state of the
    decision point, because its database has no large root. Estimate from the planning time: a
    new plan in each call adds 0.07 to 0.13 ms for each probe to a hit of 117 µs.
    Recommendation (Claude Code): accept this cost, or measure `plan_cache_mode` with a large
    root. The developer decides. The backlog item `idempotent-probe-custom-plans` holds this.
- **Not done:** a run of the steps `validation`, `closed-check`, `live-waiting` and
  `schedule-skip` in one database, at a commit with the fix. The backlog item
  `idempotent-probe-custom-plans` holds it.

#### Method for the custom plans of the probe (2026-12-26, set before any run that it judges)

Backlog item `idempotent-probe-custom-plans`, issue #27. The session that leads the work took the
technical path "measure". It needs no product decision, and it changes no product code.

**The facts of the item, checked on `main` at `a542641`** (workstation, shared, load 9 to 11, a
database of its own with 1 CPU, PostgreSQL 18.6, the real function, one transaction for each call,
a hit on a root of 10 events). An indication only:

- **Still true:** with a root of 60,000 events in another aggregate and the default
  `plan_cache_mode`, the function keeps custom plans. `NUMERIC` IDs and RFC 0073 did not change
  this: RFC 0073 sets plans only on the routines of `consumer_queues`.
- **Cost:** with 8 partitions, a call takes about 100 to 181 µs with custom plans, and about 30 µs
  with a forced generic plan. With no large root, the default selects the generic plan.
- **New fact: the number of aggregates.** `aggregates` has one partition for each aggregate. A
  kept generic plan takes a lock on each partition in each transaction, also on the partitions that
  it does not read. A custom plan locks only its own partition.

  | Partitions | Default (µs) | Forced generic (µs) | `bounded` (µs) | Locks: default / forced generic |
  | ---------- | ------------ | ------------------- | -------------- | ------------------------------- |
  | 8          | 100 to 181   | 28 to 68            | 31 to 42       | 9 / 14                          |
  | 100        | 104 to 247   | 52 to 267           | 76 to 451      | 9 / 106, calculated             |
  | 500        | 106 to 180   | 182 to 429          | 175 to 399     | 9 / 506, calculated             |
  | 1,108      | 109 to 161   | 390 to 1,042        | not measured   | 9 / 1,114                       |

  Each cell has a large root and 3 to 12 samples of 1,000 calls (500 calls with 1,108 partitions).
  The columns did not run in a balanced order. `bounded` is a design below.

- **Thus a forced generic plan is not safe for each number of aggregates.** Its time and its locks
  grow with the number of aggregates. The lock table is shared and has a fixed size: when
  85 sessions at the same time each took 1,009 locks in an open transaction, 46 of them failed with
  "out of shared memory".
- **The default has a part of this risk too.** It makes a generic plan one time in each session, to
  compare the costs. That transaction locks each partition and its index: 1,009 locks with 508
  partitions. With no large root, the default can also keep the generic plan.

**Step:** `idempotent-probe-plan` (`qa/idempotent-probe-plan.js`), only with `STEP`. Each design
replaces the real function, so each round starts with a new plan cache.

| Design     | Change of the function                                                             |
| ---------- | ---------------------------------------------------------------------------------- |
| `today`    | None: the reference                                                                |
| `control`  | None                                                                               |
| `set_only` | `SET plan_cache_mode = auto`: the cost of a `SET` clause in each call, and no more |
| `generic`  | `SET plan_cache_mode = force_generic_plan`                                         |
| `bounded`  | No setting. Conditions that are always true decrease the estimate of the root      |

- **`bounded`** adds `root >= $2`, `root <= $2`, `event_id >= 0` and `event_id <= 'Infinity'`, the
  last two as scalar subqueries. The result does not change. The estimate for the large root goes
  from 60,000 rows to 1 or 2, so the default selects the generic plan while there are few
  partitions, and goes back to custom plans when there are many. It depends on an estimate: a
  much larger root can bring the custom plans back. That size is not measured.
- **Rejected before the benchmark:** a dynamic statement on the partition itself. It plans in each
  call and took 117 to 295 µs with a large root, not less than `today`.
- **Rejected before the benchmark:** two lighter forms of `bounded`, which compare `root || ''`. The
  default kept custom plans with 8 partitions.
- **Cells:** 0, 100, 500 and 1,000 other aggregates (`SIZES`), each with no large root and with one
  root of 60,000 events in another aggregate.
- **Timed calls:** `append_hit`, a whole idempotent append that is skipped, which calls the function
  two times; `probe_hit` and `probe_miss`, the function alone on a root of 15 events. Each call
  has its own transaction, because the locks stay until the end of a transaction. Each round makes
  50 calls before the time starts and 1,000 timed calls. The run has 5 warm-up rounds and 40 rounds,
  in a balanced order.
- **Facts of each cell, not timed:** the kind of plan, and the relation locks of one probe, of one
  append and of the first seven calls of a session in one transaction.
- **Correctness, not timed,** for each design, with 20 counted calls for each cell, after the plan
  cache made its selection:
  - `skewed_*`: a root of 60,000 events in the aggregate of the probe itself, a hit, a miss, a root
    that does not exist and the large root;
  - `empty`: an aggregate with no events and with an analyze of the empty partition;
  - `grown_*`: the same session after the partition got 60,000 rows with no analyze.

**Limits. No limit changes after a run.**

| ID  | Rule                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | The run has the status complete, no environment problem, the label `reserved` at the start and the end, and a clean tree at the commit of these rules.                                                                  |
| P2  | Control: `over_today.median` of `control` is from 0.98 to 1.02. If not, that kind of that cell is not valid. At most one rerun.                                                                                         |
| P3  | Correctness: each cell of `correctness` has `passed`: no wrong result, no row from a scan of the whole partition, no scan of the whole log, and at most one index entry more than the events of the root for each call. |
| P4  | Upper limit of cost: the median of `append_hit` over `today` is at most 1.03 in each cell.                                                                                                                              |
| P5  | Benefit: the median of `append_hit` over `today` is at most 0.90 in the cell with a large root and no other aggregates.                                                                                                 |
| P6  | Locks: `locks_probe` and `locks_append` are at most 64 (the default `max_locks_per_transaction`), or at most the higher value of `today` in the two cells with the same number of aggregates.                           |
| P7  | Upper limit of the present cost: in each cell with a large root, `probe_hit` of `today` less the lowest median of all designs is at most 150 µs.                                                                        |

`probe_hit`, `probe_miss`, `set_only` and `locks_first_seven` are records that explain a result. They
give no verdict, except for P7.

P3 counted the scans, not their rows, in a first trial on the workstation (`SIZES=0`, before the
commit of these rules). `today` and `bounded` scan the partition while it is empty, which reads no row
and does no harm, so the rule now counts the rows. No other limit changed after the trial.

**What each result decides:**

| Result                                         | Decision                                                                                                                                                       |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generic` passes P3 to P6                      | Set `force_generic_plan` on the function, with a test in `tests/pgtap/idempotent-probe-plan.sql`                                                               |
| `generic` fails P4 or P6                       | Reject the setting: it moves the cost to databases with many aggregates                                                                                        |
| `bounded` passes P3 to P6                      | Build `bounded`, with a test of the plan and of the locks                                                                                                      |
| Both pass                                      | Build the one with the lower `append_hit` in the two cells of P5 and of 100 aggregates with a large root. With a difference inside p25 to p75, build `generic` |
| `bounded` fails P4 or P6 at 100 or more        | Reject it: no rule tells how many aggregates a database has. The developer can change this with a limit of the number of aggregates                            |
| No design passes, and P7 passes                | Accept the custom plans. No change of the function. The item is done after the run of the four steps                                                           |
| No design passes, and P7 fails                 | The item stays open: a new design is necessary, such as the index on the log of run d                                                                          |
| A design fails P3                              | Reject the design. If `today` fails P3, it is a defect of the product: fix it first (SOP 0005)                                                                 |
| P1 or P2 fails two times in a cell that judges | No decision from this cell. The function stays as it is, and the item stays open                                                                               |

A build needs its own commit, with `make check`. Independent of the result, `today` with more than
64 locks in a cell is a finding of the system: it gets its own backlog item.

**Run of the four steps:** `validation`, `closed-check`, `live-waiting` and `schedule-skip`, in this
order in one database, at a commit with the fix of `ecae3c4`. It passes when the report has no
environment problem, no step fails, the control of `live-waiting` and of `schedule-skip` is from 0.98
to 1.02, and `schedule-skip` ends with no call that grows: for each design and case, the median of
rounds 31 to 40 divided by the median of rounds 1 to 10 is below 1.25. It decides only the second
half of `Done when`.

**Commands,** from a clean tree at the commit of the step, on sds-01 (SOP 0019), one after the other:

```sh
node .agents/qa/swarm.js micro idempotent-probe-plan probe-plan-smoke-2026-12-26 --sizes 0 \
  --cpuset 4,12 --cgroup-parent bench.slice --max-load 8 --timeout 30
node .agents/qa/swarm.js micro idempotent-probe-plan probe-plan-2026-12-26 \
  --cpuset 4,12 --cgroup-parent bench.slice --max-load 8 --timeout 90
node .agents/qa/swarm.js micro validation,closed-check,live-waiting,schedule-skip \
  probe-four-steps-2026-12-26 --cpuset 4,12 --cgroup-parent bench.slice --max-load 8 --timeout 45
```

**Local smoke, no evidence for a decision** (`probe-plan-local-smoke-2026-12-26.json`, commit
`b1019c0`, a clean tree, the workstation, 1 CPU, label `shared`, a load of 19 at the start and 7 at
the end, `SIZES=100,1000`, 32 minutes). The step ran to its end with no environment problem. Each design
passed P3. Only 1 of the 6 controls of `append_hit` is valid (100 aggregates with a large root), so
the times are an indication. The kinds of plan and the locks do not depend on the load.

The cell gives the other aggregates and the large root. The values are the median of `append_hit` in
µs, then the kind of plan and the locks of one probe:

| Cell           | `today`           | `generic`             | `bounded`        |
| -------------- | ----------------- | --------------------- | ---------------- |
| 0, no root     | 430, generic, 18  | 418, generic, 18      | 435, generic, 18 |
| 0, a root      | 707, custom, 8    | 413, generic, 18      | 432, generic, 18 |
| 100, no root   | 478, generic, 118 | 496, generic, 118     | 808, custom, 8   |
| 100, a root    | 617, custom, 8    | 436, generic, 118     | 770, custom, 8   |
| 1,000, no root | 649, custom, 8    | 1,129, generic, 1,018 | 784, custom, 8   |
| 1,000, a root  | 574, custom, 8    | 982, generic, 1,018   | 678, custom, 8   |

- The first seven calls of a session took 232 locks with 100 other aggregates, and 2,032 with 1,000,
  in each design.
- This indicates that `generic` fails P4 and P6 at 1,000, and that `bounded` fails P4 at 100. Then the
  table above gives "Accept the custom plans", if P7 passes. The limits stay as they are.
- `today` with no large root and 100 other aggregates holds 118 locks. This is the finding of the
  system that the text above names.

#### Result for the custom plans of the probe (2026-12-26)

Report `probe-plan-2026-12-26`, commit `0813587`, receipt `59962b72`, sds-01, label `reserved`, 23
minutes, no environment problem. Each of the 24 controls is valid, and each design passes P3.

The values are the median of `append_hit` over `today` (for `today`, µs), then the locks of one
probe:

| Other aggregates, large root | `today`  | `generic`   | `bounded` |
| ---------------------------- | -------- | ----------- | --------- |
| 0, no                        | 144, 18  | 1.02, 18    | 1.05, 18  |
| 0, yes                       | 237, 8   | 0.62, 18    | 0.66, 18  |
| 100, no                      | 166, 118 | 1.02, 118   | 1.73, 8   |
| 100, yes                     | 240, 8   | 0.71, 118   | 1.20, 8   |
| 500, no                      | 264, 518 | 1.01, 518   | 1.10, 8   |
| 500, yes                     | 242, 8   | 1.10, 518   | 1.20, 8   |
| 1,000, no                    | 242, 8   | 1.56, 1,018 | 1.19, 8   |
| 1,000, yes                   | 241, 8   | 1.56, 1,018 | 1.20, 8   |

| Rule | `generic`                                           | `bounded`                               |
| ---- | --------------------------------------------------- | --------------------------------------- |
| P4   | fails: 1.10 at 500 with a large root, 1.56 at 1,000 | fails in 7 of the 8 cells: 1.05 to 1.73 |
| P5   | passes: 0.62                                        | passes: 0.66                            |
| P6   | fails: 1,018 locks at 1,000, against 8              | passes                                  |

- **P7 passes:** with a large root, `today` costs at most 31 µs more for each probe than the best
  design (limit 150 µs).
- **Decision (from the table of the method): accept the custom plans.** The function does not
  change. A database with a large root pays about 90 µs for each skipped append, and no design is
  better at each number of aggregates. The developer did not review this, and can change it.
- **Finding of the system:** `today` holds 118 locks for one probe with 100 other aggregates and no
  large root, and 518 with 500. The first seven calls of a session, in one transaction, hold 232,
  1,032 and 2,032 locks with 100, 500 and 1,000 other aggregates. RFC 0074 solves it: the function
  now always uses custom plans, which changes the decision above.

**Run of the four steps (2026-12-26): it passes.** Report `probe-four-steps-2026-12-26b`, commit
`5b77b14`, receipt `a0dfbd5f`, label `reserved`, no environment problem. `validation`,
`closed-check`, `live-waiting` and `schedule-skip` took 452 s in all, in one database.

| Comparison            | Control | Rounds 31 to 40 over rounds 1 to 10, all designs |
| --------------------- | ------- | ------------------------------------------------ |
| `live-waiting`        | 1.000   | 0.96 to 1.01                                     |
| `schedule-skip`, hit  | 1.010   | 0.99 to 1.00                                     |
| `schedule-skip`, miss | 1.012   | 0.99 to 1.00                                     |

- No call grows, so the steps before `schedule-skip` do not slow it.
- **First try:** the run at `0813587` (receipt `c6a08f9f`) stopped in `schedule-skip` with a syntax
  error. The step made one `$` from each `$$` in design `w1`. This was a defect of the step, not
  of the product, and `5b77b14` fixes it.

## Benchmark results (2026-12-08)

Reports in `.agents/benchmarks/micro/recovery-2026-12-08{a,b}.json` and
`recovery-notify-2026-12-08a.json`. Host load 1.4 to 1.8. Values are medians, with the p25
to p75 of the ratios.

| Run    | Measure                                           | Lineage | Reference (`45c8ffe`) | Ratio reference / lineage         | Control | Valid                  |
| ------ | ------------------------------------------------- | ------- | --------------------- | --------------------------------- | ------- | ---------------------- |
| a      | publication, for each call                        | 705 µs  | 772 µs                | 0.86 (0.70–1.45)                  | 0.92    | no                     |
| a      | confirmation                                      | 724 µs  | 681 µs                | 1.00 (0.72–1.32)                  | 1.01    | yes, inside the spread |
| a      | finalization                                      | 234 µs  | 147 µs                | 0.98 (0.42–1.08)                  | 0.90    | no                     |
| b      | publication                                       | 840 µs  | 758 µs                | 0.91 (0.76–1.08)                  | 0.95    | no                     |
| b      | confirmation                                      | 689 µs  | 759 µs                | 1.07 (0.86–1.35)                  | 0.99    | yes, inside the spread |
| b      | finalization                                      | 279 µs  | 273 µs                | 1.16 (0.60–1.65)                  | 1.05    | no                     |
| notify | notification of one event                         | 37.9 µs | 36.7 µs               | 0.85 (0.65–1.17)                  | 1.02    | yes                    |
| notify | the same, after the lookup of the attempt numbers | 43.1 µs |                       | 1.17 over the lineage (0.98–1.40) |         | yes                    |

The closure, the check alone, run b (run a is the same within its spread):

| Confirmed events | `ACK_RECOVERY`: dead letters | `DLQ_RECOVERY`: recoveries | Reference: dead letters | Control |
| ---------------- | ---------------------------- | -------------------------- | ----------------------- | ------- |
| 1                | 512 µs                       | 487 µs (0.87)              | 497 µs (0.98)           | 0.91    |
| 10               | 1.98 ms                      | 2.15 ms (1.05)             | 1.86 ms (0.93)          | 0.99    |
| 100              | 38.7 ms                      | 34.0 ms (0.94)             | 30.8 ms (0.87)          | 0.95    |

- **Runs a and b are not valid** for the publication and the finalization: their controls
  are outside 0.98 to 1.02. Run b added 20 untimed cycles after the DDL of each round, and 3
  times more cycles. The spread stayed large. A cycle writes, so the CPU quota of the
  server pauses rounds at random. The confirmation is valid in both runs, and its ratio is
  inside the spread: no difference is found.
- **The notification alone is valid.** The attempt number costs about 1.2 µs for each
  notification, about 0.2 % of a publication (about 760 µs). The lookup on an assignment of
  waiting work costs about 5 µs for each event, about 0.7 % of a confirmation. A
  publication does no lookup. Both are inside the limit of 3 %.
- **The closure** costs about 0.2 to 0.4 ms for each confirmed event, in each mode. The lookup of
  the mode for each event is inside the spread. A recovery costs about the same as a dead
  letter.
- The parts alone (review R1, below) replace this gap: the six indexes and the trigger are
  measured alone, with valid controls.

### The parts alone (review R1)

`make bench-micro STEP=recovery-parts`, report
`.agents/benchmarks/micro/recovery-parts-2026-12-08a.json`. Host load 1.4 to 1.8. The queue
lifecycle (a publication, a confirmation and a finalization, 600 for each round, 40 rounds
after 5 warm-up rounds) with one part changed at a time. The limits of the cycle apply,
set before runs a and b: the lineage over the reference at most 1.03, and the control from
0.98 to 1.02.

| Part                                                                    | Lineage | Reference (`45c8ffe`) | Ratio reference / lineage (p25–p75) | Control | Valid |
| ----------------------------------------------------------------------- | ------- | --------------------- | ----------------------------------- | ------- | ----- |
| The six unconfirmed indexes, with the dead-letter predicate             | 1980 µs | 1980 µs               | 1.00 (0.98–1.05)                    | 1.01    | yes   |
| The trigger of the rare events, with `event recovered` in its WHEN list | 1994 µs | 1995 µs               | 1.00 (0.98–1.03)                    | 1.00    | yes   |

- **No cost is found** for the extra predicate of the six indexes or for the extra value
  in the WHEN list. Each ratio is 1.00, inside its spread.
- **The column `consumer_recoveries`** is not timed: it is in both designs, and a removal
  would break the routines that read it. Its size is exact: the mean queue row is 132
  bytes with it and 128 bytes without it, 3 % more.
- **The whole cycle stays not valid** for the publication and the finalization (runs a and
  b). The parts alone are the result for those two calls. The other changes on that path
  are in the closure branch only, which a publication and a finalization run only when a
  connection closed.
- No capacity run (ADR A09, overall): the change adds no lock and no query to a
  publication. Run `make bench PROFILE=quick` before a merge, as SOP 0006 says.

### Idempotent events and the connection watcher (2026-12-08)

Reports in `.agents/benchmarks/micro/idempotent-watcher-2026-12-08{a,b}.json` and
`watcher-2026-12-08c.json`. Run a had rounds of about 40 ms, and host load 4.5 at its start:
no control was from 0.98 to 1.02, so it decides nothing. Runs b and c have rounds of 100 to
250 ms, with a pause before each, and host load 1.2 to 2.3. Values are medians, with the
p25 to p75 of the ratios.

| Run   | Measure                               | Candidates (µs)                                                   | Ratio over the first (p25–p75)                                 | Control            | Valid     |
| ----- | ------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------- | ------------------ | --------- |
| b     | Plain append, where the check runs    | reference 192, lineage 195, `check_in_insert` 192                 | lineage 1.007 (0.90–1.05), `check_in_insert` 1.012 (0.91–1.09) | 0.993              | yes       |
| b     | Plain batch of 100, for each event    | reference 209, lineage 194, `check_in_insert` 219                 | lineage 0.972 (0.84–1.14), `check_in_insert` 1.038 (0.94–1.15) | 0.987              | yes       |
| b     | Idempotent append against a plain one | plain 234, hit 132, miss on a new root 234, miss on 15 events 248 | 0.56, 0.99, 1.10                                               |                    | recorded  |
| b     | Probe, root of 1 event, hit / miss    | aggregates 9.7 / 9.8, index 4.0 / 4.1, table 2.1 / 4.4            |                                                                | 0.91 / 0.87        | no        |
| b     | Probe, root of 15 events, hit / miss  | aggregates 25.7 / 26.3, index 3.9 / 3.6, table 2.2 / 4.4          | index 0.15 / 0.13, table 0.09 / 0.17                           | 0.99 / 1.00        | yes       |
| b     | Probe, root of 100 events, hit / miss | aggregates 121 / 125, index 3.0 / 2.9, table 2.9 / 4.1            | index 0.03 / 0.02                                              | 1.01 / 1.09        | hit yes   |
| b     | Index write on a plain append         | none 200, index 229                                               | 1.055 (0.95–1.22)                                              | 1.084              | no        |
| b     | Table write, one row                  | 4.2                                                               |                                                                |                    | recorded  |
| b     | Idle scan, 10 / 100 / 1000 consumers  | scan 47 / 74 / 952, lookup 106 / 1060 / 16050                     | 2.3 / 12.3 / 16.9                                              | 0.97 / 1.17 / 1.02 | 1000: yes |
| c     | Idle scan, 10 / 100 / 1000 consumers  | scan 42 / 79 / 938, lookup 110 / 1084 / 16374                     | 2.7 / 11.5 / 17.3                                              | 1.07 / 1.15 / 0.97 | no        |
| b     | Run log for each run                  | each run 335, each minute 16, off 0                               | 0.048                                                          | 0.94               | no        |
| c     | Run log for each run                  | each run 1819, each minute 44, off 0                              | 0.025 (0.023–0.030)                                            | 1.011              | yes       |
| b / c | Whole idle run, 1000 consumers        | 1210 (delete in each run) / 496 (delete each minute)              |                                                                |                    | recorded  |

- **A plain append pays nothing measurable** for the idempotent check: 1.007 single and 0.972
  in a batch, inside the limit of 1.02 and inside the spread. A lookup of the contract in
  `log_insert` fails the limit in a batch (1.038).
- **The probe of the projection grows with the root**: 10 µs at 1 event, 26 µs at 15, 125 µs
  at 100. An index or a table is 3 to 40 times faster. The index adds a write to each append,
  and its run was not valid. The table adds a write only to an idempotent append. For the
  first event of a workflow, a miss on a new root, the projection costs nothing (0.99).
- **The scan is 17 times cheaper than a lookup for each consumer** at 1000 consumers.
- **A delete of the run log once a minute costs 2.5 % of a delete in each run.** In run c,
  the rolled-back rows of earlier rounds made each delete scan more rows, so both designs
  cost more than in run b. The ratio is valid in run c.
- No capacity run (ADR A09, overall): the idempotent check adds no lock and no query to a
  plain append, and the watcher runs outside the write path. Run `make bench
  PROFILE=quick` before a merge, as SOP 0006 says.

### Rerun of the comparisons that were not valid (run d, 2026-12-09)

Report in `.agents/benchmarks/micro/idempotent-watcher-2026-12-08d.json`, steps
`idempotent-lookup` and `watcher-idle`. Host load 1.0 at the start and 1.3 at the end. Values
are medians, with the p25 to p75 of the ratios.

| Measure                                | Candidates (µs)                                                   | Ratio over the first (p25–p75)                  | Control               | Valid    |
| -------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------- | --------------------- | -------- |
| Whole append, 1 event, miss            | aggregates 236, index 236, table 369                              | index 1.025 (0.80–1.14), table 1.50 (1.35–1.68) | 1.010                 | yes      |
| Whole append, 15 events, miss          | aggregates 249, index 248, table 381                              | index 0.989 (0.83–1.11), table 1.52 (1.32–1.64) | 0.987                 | yes      |
| Whole append, 100 events, miss         | aggregates 375, index 302, table 394                              | index 0.79 (0.63–0.84), table 1.04 (0.99–1.10)  | 1.012                 | yes      |
| Whole append, 1 / 15 / 100 events, hit | aggregates 78 / 113 / 125, index 54 / 70 / 70, table 47 / 70 / 76 |                                                 | 1.063 / 0.966 / 1.036 | no       |
| Probe, 1 event, hit / miss             | aggregates 10.3 / 10.6, index 6.3 / 6.0, table 5.0 / 3.7          | index 0.58 / 0.57, table 0.44 / 0.36            | 1.005 / 0.993         | yes      |
| Probe, 15 events, hit / miss           | aggregates 9.7 / 28.4, index 6.4 / 5.9, table 4.5 / 3.8           | miss: index 0.21, table 0.13                    | 1.163 / 0.986         | miss yes |
| Probe, 100 events, hit / miss          | aggregates 12.8 / 143, index 6.1 / 6.2, table 4.0 / 3.7           | index 0.51 / 0.043, table 0.36 / 0.025          | 1.013 / 0.984         | yes      |
| Index write on a plain append          | none 208, index 213                                               | 0.997 (0.87–1.11)                               | 0.928                 | no       |
| Idle scan, 10 consumers                | scan 64, lookup 198                                               | 3.07 (2.77–3.32)                                | 0.985                 | yes      |
| Idle scan, 100 consumers               | scan 148, lookup 1672                                             | 11.1 (10.7–11.8)                                | 0.963                 | no       |

| Job, consumers | Share of one core at 1 s (p25–p75) | At 2 s (p25–p75)   | CPU per run at 1 s / 2 s | `connections_watch` alone | Valid |
| -------------- | ---------------------------------- | ------------------ | ------------------------ | ------------------------- | ----- |
| 100            | 0.94 % (0.93–0.95)                 | 0.44 % (0.37–0.59) | 9.4 / 8.7 ms             | 0.11 ms                   | yes   |
| 1000           | 1.14 % (1.05–1.16)                 | 0.65 % (0.55–0.69) | 11.4 / 13.0 ms           | 0.94 ms                   | yes   |

- **The lookup stays the projection.** At 15 events, a miss is equal with the index (0.989,
  inside the spread) and 52 % more with the table. A candidate had to be cheaper for a hit and
  for a miss, so the hit, which was not valid, cannot change the result. The table is slower
  in a whole append, although its probe is the fastest, because each append that is not
  skipped writes its row and its index. The index is cheaper only at 100 events.
- **The index write** was again not valid. No decision depends on it: the index fails the
  rule at 15 events without it.
- **The scan stays:** 3 times cheaper at 10 consumers (valid), 11 times at 100.
- **The interval changes from 1 to 2 seconds.** Each run starts a new process of pg_cron, about
  10 ms of CPU, against 0.1 to 0.9 ms for the procedure. At 1000 consumers, 1 second costs
  1.14 % of one core, more than the limit of 1 %. In the container quota of 0.5 CPU, that is
  2.3 %.
- The balanced order made the controls valid in 9 of 15 comparisons. The hits (rounds of 70
  to 190 ms) and the plain appends of the index write stay noisy.

### The connection watcher as a loop (run e, 2026-12-09)

Reports: `.agents/benchmarks/micro/watcher-loop-2026-12-09e-partial.log` (100 consumers),
`watcher-loop-2026-12-09f.log` (1000 consumers) and `watcher-loop-2026-12-09g.json` (the delay
after a crash). Limits and rule: "The connection watcher as a loop (run e)" above.

- **Background load.** At 100 consumers, the forex demo of `.agents/demo` ran on the host
  during each row. At 1000 consumers and for the delay, only the idle development database
  ran. Host load 2.9 at the start of the 1000 part, 1.4 at its end, and 1.5 at the end of the
  delay part. In each part, the paused windows used 11.7 to 12.2 % of one core, so that is
  the idle cost of the container, not of the demo.
- **The 1000 part ran two times.** The first run was stopped: the demo stopped during its
  first rows. Its 1000 rows are not used. The 1000 part and the delay ran again
  (`SIZES=1000`, then `SIZES=0`). The first try of the delay failed when it used all of its
  200 groups. The step now has 320.

| Consumers                                              | Control | Job of run d, 1 s  | Job of run d, 2 s  | Loop, 1 s                | Loop, 2 s               | Valid |
| ------------------------------------------------------ | ------- | ------------------ | ------------------ | ------------------------ | ----------------------- | ----- |
| 100, with the demo load on the host, not for decisions | -0.07 % | 1.07 % (0.99–1.08) | 0.27 % (0.20–0.58) | -0.15 % (-0.23 to -0.05) | -0.01 % (-0.01 to 0.03) | yes   |
| 1000                                                   | -0.02 % | 1.07 % (1.05–1.18) | 0.62 % (0.58–0.63) | 0.22 % (0.17–0.25)       | 0.12 % (0.09–0.19)      | yes   |

Shares of one core, median (p25–p75), over 6 rows. The job of run d started 55 runs in a
window at 1 second and 27 at 2 seconds; the loop started 1.

| Delay after a crash, 1000 consumers, interval 1 s | Closures | Median | p90    | Maximum | Last 1.5 s of a minute, maximum |
| ------------------------------------------------- | -------- | ------ | ------ | ------- | ------------------------------- |
| Job of run d                                      | 120      | 0.44 s | 0.94 s | 1.10 s  | 1.10 s                          |
| Loop                                              | 119      | 0.44 s | 0.72 s | 1.00 s  | 0.90 s                          |

- **The loop replaces the job of run d.** At 1000 consumers, the p75 of the loop is below
  the p25 of the job of run d at each interval: 0.25 against 1.05 % at 1 second, 0.19 against
  0.58 % at 2 seconds. At 100 consumers, the loop is below the noise.
- **The loop keeps the delay.** Its median is equal (0.44 s), and its maximum is 1.00 s, below
  the limit of 3 s. The gap at the end of a minute is 0.98 to 1.01 s, from the end of a run
  at second 59 to the start of the next, so it is about one interval. A closure in that gap
  waits at most about one interval.
- **The interval goes back to 1 second.** The loop at 1 second costs 0.22 % of one core at
  1000 consumers, below the limit of 1 %. That is about 2.2 ms of CPU for each second: the
  round, its two commits and its sleep. The start of the process each minute is about 0.2 ms for
  each second.

### The transaction lock of the watcher (run L2, 2026-12-09)

`make bench-micro STEP=watcher-xact`, machine free, report
`.agents/benchmarks/micro/watcher-xact-2026-12-09.json`. Limits set before the run (see "The
transaction lock of the watcher").

| Comparison                                | Control | Session lock | Transaction lock | Ratio (p25–p75)  | Valid |
| ----------------------------------------- | ------- | ------------ | ---------------- | ---------------- | ----- |
| The part: lock work and two COMMITs       | 0.984   | 5.00 µs      | 1.32 µs          | 0.28 (0.24–0.61) | Yes   |
| The round: scan, sleep of zero, lock work | 1.149   | 23.1 µs      | 21.0 µs          | 0.92 (0.74–1.05) | No    |

The part is valid, and the transaction lock costs about a quarter of the session lock. The round
is not valid, and its ratio is inside the spread of its control (0.74–1.66). No decision depends
on it, so no rerun. The part is as expected: the transaction lock is cheaper. The round is not evidence.

## Tests (RFC 0057)

- `tests/pgtap/recovery-modes.sql`: the defaults, the contract, each mode for unconfirmed
  and confirmed work at a closure, the unconfirmed dead letter in the lists and the
  statistics, the place in the order, the limit, several subscriptions in one group,
  the guard, and the replay. Review R1 added: the default boundary (3 recoveries, a dead
  letter at the 4th closure), the closure in a group with several modes, the closure after
  a removal, the attempt number of an assignment of waiting work, a deadline with
  `DLQ_RECOVERY`, the index builder without a limit, a limit of `2.0`, and the refusal of a
  dead letter by the release and assignment projections. Review R2 changed the deadline
  case: the deadline is one hour later, and the closure comes before it, so the case does
  not depend on the clock.
- `tests/pgtap/index-builder-group.sql` (review R2): a writer or a publisher cannot
  register a subscription or a consumer of the group `index builder`, by each path. The
  builder dead-letters work that is not an index build, and gives no job to pg_cron.
- `tests/portal/browser/portal.spec.ts`: an unconfirmed dead letter shows no Confirmed
  step.
- `tests/pgtap/notification-groups.sql`: the attempt number in the notification.
- `tests/sdk/consumer.feature`: a real closed connection, `DLQ_RECOVERY`, and attempt 2.
- `tests/sdk/consumer-helper.feature` (option G): the wait, the start, a lost connection and
  the stop signal, a new connection that gets the recovered work with attempt 2, the stop, and
  the reports to the application.
- `qa/replay-order.js`: the rule of "event recovered" and "event dead-lettered". Review R2:
  the assignment must be in the same group as the decision. A dead letter of the index
  builder needs no closure.
- `qa/connections-closed.js`: a real closure makes an unconfirmed dead letter.
- Changed: `connections-closed.sql`, `dead-letters.sql`, `admin-reads.sql`, `behavior.sql`,
  `qa/coordination.js`, `qa/queue-notifications.js`, `qa/consumer-unregister.js`: the
  closure appends "event recovered", not "event released", and each notification has 9
  values.

- Idempotent events (question 4): `tests/pgtap/idempotent-events.sql` (the property, the
  single, queue, due and batch forms, another root, a plain event, another version, a plain
  insert, a replay that fails, one value for all versions, a registration after the removal
  of all versions, a stale cache of a removed contract, and a schedule whose root has the
  event); `qa/write-api.js` (two concurrent appends store one
  event, and REPEATABLE READ and SERIALIZABLE fail with 25000); `tests/sdk/log.feature` (a
  repeated append and a batch); `tests/event-contracts.feature` (the rule).
- The connection watcher (question 7): `tests/pgtap/connection-watcher.sql` (the job, an idle
  run appends nothing and records no connection, a closed consumer in a quiet group is
  recovered and its work goes to an online consumer, `NO_RECOVERY` gives a dead letter, the
  groups in name order, a commit between groups); `qa/connections-closed.js`, case 14 (a
  real closure in a quiet group) and case 15 (a cancel in the sleep leaves no lock);
  `tests/consumer-coordination.feature` (the rule).

### The chaos test (question 8)

`make chaos [EVENTS=n] [KILLS=n] [SEED=n]` runs `tests/chaos/consumers.feature` with Vitest and
quickpickle, as `make check-sdk` does (RFC 0047), on one disposable database from the global
setup of `tests/sdk`. It is the first check of a change to the closure, the recovery modes,
the watcher or the consumer part of the SDK.

| Choice                    | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The stand-ins             | Real processes: `tests/chaos/consumer.ts` and `producer.ts`. Node.js runs them from the TypeScript source, with the SDK from `dist/` (`make chaos` runs `make sdk` first).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | A kill must end a process and its socket, as in production. In-process clients cannot show it.                                                                                                                                                                                                                                                                                                                                                                                                    |
| The consumer              | It follows SOP 0010 with the SDK helper `startConsumer`: client keepalives, listen, register, `completeNotification`, confirm, the task (a random wait of 300 to 600 ms), finalize. Profiles: early (confirm at once), late (wait 300 to 600 ms before the confirmation), serial (one item at a time). After a lost connection, it sends no more messages of that work, and connects again as a new consumer in the same process (option G, 2026-12-19). It stops when another connection unregisters it, unless the scenario starts it with the setting to stay. Since 2026-12-21: the profile ahead (confirm each item at once, one task at a time); a gated item, whose task of attempt 1 waits for a message of the test or for the stop signal; a stop message, after which it calls `stop()` of the helper and ends with code 0; and a confirmation that the database refuses with SQLSTATE 55000, which it reports, with no task.                       | Each profile makes a different state at a kill: confirmed tasks in flight, or unconfirmed work.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Handlers at the same time | `listen` calls the handler for each notification at once, so the calls of two handlers overlap on the one consumer client. The SDK sends its own statements on a `pg.Client` one after the other: a chain for each client, with its tail in a WeakMap (`src/sdk/serial.ts`). A pool has no chain. Each statement keeps its result and its error, and a failed statement does not stop the chain. Statements that the application sends on the client itself are not in the chain (SOP 0010, step 5).                                                                                                                                                                                                                                                                                                                                                                                                                                                           | node-postgres queues overlapping statements now, warns about it, and pg 9 removes that queue. The fix in the SDK makes each consumer that follows the README safe, not only the stand-in. Cost (review C2, `make check-sdk`, 3 runs): isolated, on a client that answers at once, 0.09 to 0.11 µs a call without the chain, 0.15 to 0.23 µs with an empty chain, and 0.27 to 0.32 µs with a full chain; overall, on the consumer connection, 120 to 161 µs a call in each case, inside the noise. |
| The side-effect record    | Before the task starts, the consumer sends the event ID, the attempt number and the consumer ID of its connection to the test over IPC, and waits until the message is sent. The test keeps the records in memory. The consumer also reports each confirmation with its attempt number.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | The record of a task is never lost when the process dies after it (option E1). No table in the event database, so the test adds no load to it.                                                                                                                                                                                                                                                                                                                                                    |
| The producer              | It publishes each item as an idempotent event (question 4), with the item key as the root. After a crash, a new producer sends all items again from the start.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | It shows that R4 is fixed: a second send returns the same event ID, and publishes nothing.                                                                                                                                                                                                                                                                                                                                                                                                        |
| The kills                 | SIGKILL of the process, or `pg_terminate_backend` of the server process of its consumer ID, on a second owner connection; the test checks that it returns true. After `pg_terminate_backend`, the process connects again as a new consumer. Targeted kills fire one after the other, on the first message that matches: a task, a task of an item with a deadline, or a "taken" message before the confirmation. Random kills fire at random points of the progress, when the consumers took 5 to 60 % of the work (the first "taken" message of each group and event), and take a consumer with work in flight; when none has work, the kill waits. Each planned kill must fire. A new process starts in the place of each dead one. Since 2026-12-21, a crash of the server: `COPY (SELECT 1) TO PROGRAM 'kill -9 $PPID'` on the disposable test database ends a server process, and PostgreSQL ends all connections and starts again in the same container. | Targeted kills make each outcome of a mode happen in each run. An idle victim tests nothing: one early consumer can take most of the work of its group. A kill on progress fires while work is in flight, also on a slow machine. Dead letters are never finalized, so a count of finalized tasks can stay below a threshold when many kills fire.                                                                                                                                                |
| No flaky waits            | A seeded generator (`CHAOS_SEED`, default 57) gives the random values. The run waits for the database state (each event finalized or a dead letter), not for a time. The interval of the watcher comes from `cron.job`. Since 2026-12-21, a gate in place of a duration for a side effect that does not end, and a ping barrier: the stand-in answers a message of the test, and the IPC channel keeps the order, so each message before the answer is recorded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | The process timing still differs between runs, so the counts can differ. The checks are rules that hold for each timing.                                                                                                                                                                                                                                                                                                                                                                          |
| The checks                | Each event is finalized once (one "event finalized"), or is a dead letter of a consumer that died, with a cause that the mode allows: `NO_RECOVERY` (confirmed or not), `ACK_RECOVERY` (confirmed), `DLQ_RECOVERY` (a deadline), or the recovery limit. A task runs at most once with `NO_RECOVERY` and `ACK_RECOVERY`, and at most once for each attempt with `DLQ_RECOVERY`. An unconfirmed dead letter had no task. The last task of a finalized event has the attempt number of its last assignment. `NO_RECOVERY` recovers no event. No event has more recoveries than the limit of its group. With `ACK_RECOVERY`, no confirmation has an attempt number lower than the last attempt of its event: confirmed work does not come back.                                                                                                                                                                                                                    | The outcomes of the decision, for each event, read from `consumer_queues` and the log as the owner.                                                                                                                                                                                                                                                                                                                                                                                               |
| `make check`              | No. `make chaos` and `make check-deep` run it (RFC 0059). A default run takes 126 to 160 s since 2026-12-21, with 24 tests (50 to 90 s before, with 9 tests). After review C2, it passed in each of 6 runs: 3 default runs, 1 run with 60 kills, 1 large run, and 1 in `make check`, which then ran the chaos test. With the SDK helper (2026-12-19): a default run (77 s), `SEED=4242` (110 s) and `EVENTS=400 KILLS=40` (121 s; 14 kills with `pg_terminate_backend`, 49 consumers in 35 processes) passed.                                                                                                                                                                                                                                                                                                                                                                                                                                                  | It is the only test with real processes that die. The time is small next to the other checks.                                                                                                                                                                                                                                                                                                                                                                                                     |

Scenarios, and a default run (seed 57, 2026-12-09):

| Scenario                                                                                                                                           | Result                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NO_RECOVERY`: a kill in a task (`pg_terminate_backend`), then one before a confirmation (SIGKILL), 3 consumers that confirm late, 24 items        | 20 finalized, 4 dead letters (2 confirmed, 2 unconfirmed). The event of the kill in a task is a confirmed dead letter, the event of the kill before the confirmation an unconfirmed one. 0 recoveries, 0 tasks two times                                                                 |
| `ACK_RECOVERY`: the same kills with SIGKILL                                                                                                        | 22 finalized, 2 confirmed dead letters. The unconfirmed work went back and was finalized with attempt 2. 0 tasks two times                                                                                                                                                               |
| `DLQ_RECOVERY`: a kill in a task, then one in the task of an item with a deadline, each 4th item with a deadline                                   | 23 finalized, 1 dead letter (the deadline). The killed task ran again with attempt 2: 1 event with tasks of attempts 1 and 2                                                                                                                                                             |
| The recovery limit: a poison item, 3 serial consumers, the default mode and limit, 20 items                                                        | The poison item is an unconfirmed dead letter after 3 recoveries. 4 consumers died on it. The other 19 events were finalized once                                                                                                                                                        |
| The recovery limit of confirmed work: a poison item that stops the consumer in its task, `DLQ_RECOVERY` with limit 2, 3 serial consumers, 20 items | The poison item is a confirmed dead letter at the limit, after 2 recoveries, with tasks of attempts 1, 2 and 3. 3 consumers died on it. 19 finalized                                                                                                                                     |
| The watcher, `ACK_RECOVERY` and unconfirmed work, `DLQ_RECOVERY` and confirmed work, no new event                                                  | Consumer B got the work with attempt 2 after 759 ms and 1133 ms. The limit is 3 intervals of the job (6 s)                                                                                                                                                                               |
| The idempotent producer: a kill after item 10 of 20, then all 20 again                                                                             | The same event ID for each of the 10 items. One event and one publication for each item                                                                                                                                                                                                  |
| The three modes at once: 3 groups of 3 consumers, 6 random kills, the producer killed after item 31 of 60                                          | `NO_RECOVERY`: 55 finalized, 5 dead letters (4 confirmed, 1 unconfirmed). `ACK_RECOVERY`: 56 finalized, 4 confirmed dead letters. `DLQ_RECOVERY`: 60 finalized, 2 recoveries, 1 event with a task two times. Each of the 6 kills fired, 2 in each group, with 11 events in flight in all |

- Review C2 (2026-12-09): 3 default runs (59 to 62 s), `EVENTS=60 KILLS=60` (59 s) and
  `EVENTS=400 KILLS=40` (80 s) passed, with no warning of node-postgres. With 60 kills,
  `NO_RECOVERY` finalized 37 of 60, `ACK_RECOVERY` 31, and `DLQ_RECOVERY` 55 (5 dead letters
  at the recovery limit). Before review C2, a count of finalized tasks could stay below the
  threshold of a kill, so that kill never fired.
- A large run, `make chaos EVENTS=400 KILLS=40` (87 s): `NO_RECOVERY` 380 finalized and 20 dead
  letters; `ACK_RECOVERY` 360 finalized, 40 confirmed dead letters, 3 recoveries;
  `DLQ_RECOVERY` 400 finalized, 48 recoveries, 39 events with a task two times. Each of the 40
  kills fired. No problem in any group.
- The `DLQ_RECOVERY` scenario takes 10 to 48 s: its due items wait for the first run of the
  pacer after the start of the database (SOP 0010, step 6). The other scenarios take 1 to 7 s,
  and the three-mode run of the large run 37 s.
- The time limits come from `CHAOS_EVENTS`: the settle limit is 2 minutes and 500 ms for each
  item. The step limit is higher, so the settle error shows, and the test limit leaves time for
  the After hook. The After hook kills each stand-in, also after a failure. A stand-in also
  stops when the IPC channel to the test closes.
- Check that the test can fail: two mutations, then removed. A consumer that starts the task
  before the confirmation failed `NO_RECOVERY` ("an unconfirmed dead letter, but its task
  ran"), `ACK_RECOVERY` ("the task ran 2 times") and the three-mode run. A contract that is not
  idempotent failed the producer scenario and the three-mode run.
- Review C1 added four mutations, then removed them. In `consumer_queues_release_closed`:
  `NO_RECOVERY` that gives unconfirmed work back failed `NO_RECOVERY` and the three-mode run
  ("recoveries in NO_RECOVERY"); `ACK_RECOVERY` that gives confirmed work back failed
  `ACK_RECOVERY` ("confirmed in attempt 1, but recovered to attempt 2"); a limit test of `<=`
  for confirmed work failed the poison task ("3 recoveries, more than the limit of 2"). In the
  test, random kills planned after the end of the work failed the three-mode run ("each random
  kill fired").
- Since 2026-12-19, a `pg_terminate_backend` ends only the connection, and the stand-in
  connects again with the SDK helper (option G). Since 2026-12-21, the chaos test covers a
  graceful stop, a hung consumer, a long side effect, confirmed work that did not start, the
  dead letters of an incident and a crash of the server (see the next section). Not covered:
  a long time on the clock (the 40 s of the keepalives), a silent network loss, a handler that
  ignores its stop signal, and a stop and a start of the container.

### Graceful stop, hung consumer, long side effect and restart (2026-12-21)

Backlog `graceful-stop-and-dead-letter-tools` (issue #27). The chaos test gets scenarios for a
graceful stop, a hung consumer, a long side effect, the dead letters of an incident and a crash
of the server. Their results tell if options B, F and H have a need. The rules below were set
before the first run.

- **Gates, not durations.** The task of a gated item waits for a message of the test, or for
  the stop signal of its connection. The gate applies to attempt 1 only. A side effect that
  "does not end" is a gate that the test never opens. No new step asserts a time. Each time
  limit only stops a test that hangs (SOP 0021, step 4).
- **A stop:** the test sends a message, the stand-in calls `stop()` of `startConsumer`, and
  ends with code 0. A stop is not a death. A stand-in whose confirmation is refused with
  SQLSTATE 55000 starts no task, and tells the test (SOP 0010, step 9).
- **"The stop has not ended":** the stand-in answers a message of the test after the given
  state, and sent no end of the stop before that answer. The IPC channel keeps the order of
  the messages (SOP 0021, step 5).

| Scenario                            | What it shows                                                                                                           | Need, set before the run                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1: a graceful stop, three modes    | The confirmed task finishes, the unconfirmed and the waiting work go back with no recovery, and no task repeats.        | F: pass in the three modes shows no need for a stop whose handlers end. A dead letter, a recovery, a second task or an accepted confirmation does not agree with "the graceful stop works today": a stop condition (SOP 0020), or a fix of a confirmed low-risk defect.                                                                                     |
| S2: a stop with a hung handler      | `stop()` stays pending. A kill then gives the task the outcome of a kill in a task.                                     | F, time limit: a stop that is pending shows that the helper cannot end a stop alone. An outcome equal to a kill in a task shows that the database needs no tool.                                                                                                                                                                                            |
| S3: a hung consumer                 | The system gives the hung work no outcome. The ongoing list shows it, and the end of its connection applies the mode.   | B: a need when the hung work has no outcome and the list does not show it, or the end of the connection does not apply the mode. No need when the list shows it and the end applies the mode: then only the automatic finding is missing, which is a decision (question 11). An outcome without an action does not agree with "Not done": a stop condition. |
| S4: a long side effect              | A task in flight during a closure pass that recovers other work, then it ends.                                          | B: S3 and S4 are the same to the database until the end. A fact for question 11, not a need.                                                                                                                                                                                                                                                                |
| S5: confirmed work not started      | A consumer that confirms ahead and stops: its confirmed work that did not start stays with it.                          | F, the entry point: a need only for a consumer that confirms ahead.                                                                                                                                                                                                                                                                                         |
| S6: the dead letters of an incident | The list finds each dead letter and tells confirmed from unconfirmed, one call handles each, the statistics count them. | H: pass shows no need. No scenario can show a need for a handled reason. A bulk handle is tested only at the sizes of the runs.                                                                                                                                                                                                                             |
| S7: a crash of the server           | Each consumer process connects again, and its work gets the outcome of its mode.                                        | Pass: option G also survives a restart, and no need for B or F. A consumer that does not come back is a defect of G.                                                                                                                                                                                                                                        |

#### Results (2026-12-21)

`make chaos` passed with the 24 tests: the 9 tests before, and the new 15 (S1, S2, S3 and S5 with
the three modes each, S4, S6 and S7). Each new test took 2.3 to 6.1 s. A whole run took
126 to 160 s in 3 runs in a row (`make chaos`, with the build), and the tests alone 116 to 162 s
in the runs before.

| Scenario                            | Result                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S1: a graceful stop, three modes    | In each mode, consumer A was offline with its connection open, item 1 stayed confirmed with A, and items 2 and 3 waited with no recovery. A finalized item 1 after its stop, and ended with code 0. The database refused the confirmation of item 2 by A with SQLSTATE 55000, and A started no task. B finalized items 2 and 3 with attempt 1. No dead letter, no recovery.          |
| S2: a stop with a hung handler      | `stop()` stayed pending. B got item 2 from the unregistration, and finalized it with attempt 1. After the kill of A: `NO_RECOVERY` and `ACK_RECOVERY` made item 1 a confirmed dead letter; `DLQ_RECOVERY` finalized it with attempt 2, after 2 tasks. This is the outcome of a kill in a task.                                                                                       |
| S3: a hung consumer                 | After the closure pass that found consumer C, the item of A stayed confirmed with A, and A stayed online. The ongoing list showed it with its confirmation time. An unregistration by another connection did not change it. After `pg_terminate_backend` of A: a confirmed dead letter (`NO_RECOVERY`, `ACK_RECOVERY`), or finalized with attempt 2, after 2 tasks (`DLQ_RECOVERY`). |
| S4: a long side effect              | The item of C was finalized with attempt 2 while the task of A ran. The item of A stayed confirmed, and after the end of the side effect it was finalized with attempt 1, after 1 task.                                                                                                                                                                                              |
| S5: confirmed work not started      | The stop released no event: items 2 and 3 stayed confirmed with A, and the stop stayed pending. After the kill: confirmed dead letters with no task (`NO_RECOVERY`, `ACK_RECOVERY`), or finalized with attempt 2, after 1 task (`DLQ_RECOVERY`).                                                                                                                                     |
| S6: the dead letters of an incident | The list of the group showed items 1 and 2 with consumer A, a confirmation time for item 1 and SQL NULL for item 2. The statistics counted 2 dead letters. 2 calls handled them (22 ms). Then the list was empty, and the statistics still counted 2.                                                                                                                                |
| S7: a crash of the server           | `COPY (SELECT 1) TO PROGRAM 'kill -9 $PPID'` ended a server process, and PostgreSQL ended all connections and started again in the same container. Each of the 3 consumer processes reported 3 failed attempts, then connected again as a new consumer. No process ended. Each item got the outcome of its mode at the new registration.                                             |

Checks that the new assertions can fail (each mutation was removed after its run):

- The stand-in reports the task before the confirmation: S1 failed at "starts no task for it"
  in the three modes, and the old scenarios failed their outcome checks.
- The stand-in reports the end of the stop before `stop()` ends: S1, S2 and S5 failed at "the
  stop of consumer "A" has not ended" (9 tests).
- The gate opens by itself: S1 to S7 failed (15 tests), for example S3 at "stays confirmed with
  consumer "A"".
- The stand-in ends at a failed connection attempt during a restart: only S7 failed.

F shows a need only for the time limit of `stop()`, and for an entry point only with a consumer
that confirms ahead. B and H show no need.

| Option                                           | Verdict                                                                                                                                                                                                                                                            | Limits                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| F: a stop whose handlers end                     | Shows no need (S1).                                                                                                                                                                                                                                                | One consumer, one group, three items.                                                                                                              |
| F: a time limit of the stop                      | Shows a need (S2). The application cannot end a pending stop, except with an exit of the process. The database needs no tool: a kill gives the outcome of the mode.                                                                                                | Only the SDK helper is tested. A handler that ignores its stop signal is not tested.                                                               |
| F: an entry point that gives back confirmed work | Shows a need only for a consumer that confirms ahead (S5). A consumer that confirms when the work starts has no such work.                                                                                                                                         | The cost of a dead letter with no task is not measured.                                                                                            |
| B: a time limit on confirmed work                | Shows no need by the rule (S3): the ongoing list shows the hung work, and the end of its connection applies the mode. Only an automatic finding is missing, which is a decision (question 11). S4 shows that the database cannot tell a hung task from a long one. | No long time on the clock, and no silent network loss.                                                                                             |
| H: dead-letter tools                             | Shows no need (S6).                                                                                                                                                                                                                                                | No scenario can show a need for a handled reason. A bulk handle is tested only with 2 dead letters. The statistics count handled dead letters too. |
| G: the consumer helper after a crash             | Survives a crash of the server (S7).                                                                                                                                                                                                                               | A stop and a start of the container is not tested: the host port can change.                                                                       |

`make check` did not run: the only change in `src/` is Markdown (`src/sdk/README.md`), `make
lint` passed, and a parallel experiment loaded the workstation.

AI work, from the usage records: about 650k tokens to the first review (plan 257k,
implementation 343k, review about 50k). The estimate was 550k to 900k tokens.

### The time limit of the stop (Claude Code, 2026-12-24)

Questions 10 (b) and 11 (a). `stop({ timeoutMilliseconds })` of the SDK helper waits at most
that time. Then it aborts the stop signal and closes the connection.

| Part             | Decision                                                                                                        | Reason                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Range            | The limit covers the full stop: the unlisten, the unregistration, the handlers and a connection attempt.        | A statement of a handler also blocks the unlisten and the unregistration, because the SDK sends the statements of a client one by one. |
| Close            | The helper destroys the socket. It does not send a termination message.                                         | `client.end()` of an idle connection waits for the server, so a server that does not answer blocks it.                                 |
| Result           | The promise resolves. `onError` gets a `ConsumerStopTimeoutError` one time, and it is the reason of the signal. | The same as a loss during a stop. An application can always exit after the promise.                                                    |
| Second call      | It returns the same promise, and can give a limit to a stop that has none.                                      | A service can start a stop with no limit, and set the limit later.                                                                     |
| Limit, not valid | A `RangeError`, and the consumer does not stop: 0 or less, NaN, or above 2147483647 ms.                         | `setTimeout` runs a longer delay at once, so the limit would end the work at once.                                                     |
| No limit         | No change of the behavior.                                                                                      | The item asks for it. The scenarios of the stop from before pass without a change.                                                     |

Limits:

- A handler that ignores its signal still runs in the process. Thus the application must exit
  after the stop.
- The server finds a closed socket only after its current statement ends, because
  `client_connection_check_interval` stays 0 (RFC 0028). A check showed it: the server process
  still ran `pg_sleep` after the stop ended, and was gone after the statement. Until then, the
  recovery mode does not apply.

Tests:

- `tests/sdk/consumer-helper.feature` (`make check-sdk`): 10 new tests. A handler that ignores
  its signal gets the abort, the stop ends, and no server process stays. Then the next consumer
  gets the event with attempt 2 (`DLQ_RECOVERY`), or the event is a confirmed dead letter
  (`ACK_RECOVERY`).
- `tests/chaos/consumers.feature` (`make chaos`): a stop with a time limit in the three modes,
  with real processes. The outcome is that of a kill in a task (S2).
- The handbook procedure: its two SQL statements ran with a login that has only the roles of the
  procedure. The dead letter and the recovery of the two groups followed.

Mutations of the helper. Each one ran alone, and was removed after its run:

| Mutation                                               | Target           | Tests that failed                                                                        |
| ------------------------------------------------------ | ---------------- | ---------------------------------------------------------------------------------------- |
| The timer of the limit does nothing                    | `make check-sdk` | 6 of 83: each scenario in which the stop reaches its limit, at "the stop ends"           |
| The timer of the limit does nothing                    | `make chaos`     | 3 of 27: the new scenario in the three modes, at "the stop ends"                         |
| The socket stays open                                  | `make check-sdk` | 2: a statement of the handler, and a connection attempt                                  |
| The signal does not abort                              | `make check-sdk` | 3: the reason of the signal, and the report to `onError`                                 |
| The stop waits for the handlers also after the limit   | `make check-sdk` | 4: the scenarios with a hung handler                                                     |
| `stop()` without a limit gets a default limit of 50 ms | `make check-sdk` | 5, of which 3 scenarios from before: a stop, a stop that waits, and a loss during a stop |

The backlog items `consumer-stop-time-limit` and `consumer-recovery-options` are done: each
option of this RFC is built, rejected or decided. The real token use is unknown.

## Open questions for the developer

1. The limit of 3 for `ACK_RECOVERY` now makes unconfirmed work a dead letter after 3
   recoveries, at the 4th closure. Is 3 right, or should the default of `ACK_RECOVERY` be
   higher? **Answer (developer, 2026-12-09):** 3 is right.
2. A subscription change needs a removal and a new registration. Is a "recovery changed"
   event needed? **Answer (developer, 2026-12-09):** no. A removal and a new registration is
   the way to change the mode.
3. Should an unregister of another consumer by an administrator count as a recovery?
   **Answer (developer, 2026-12-09):** no.
4. The names keep the developer's upper case. Lower-case words, such as `ack recovery`,
   would follow the other contract values. **Answer (developer, 2026-12-09):** upper case
   stays. All enum values use upper snake case (SOP 0017).
