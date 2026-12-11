# RFC 0052: Batch writes

2026-12-04 · Developer and Claude Code · Outcome: accepted, built

## Problem

- Each append entry point takes one event. A batch of 1000 events needs 1000 calls, and
  thus 1000 round trips to the server.
- The SDK has no batch helper.

## Decisions (developer, 2026-12-04)

- **Scope:** a batch has one event: the same aggregate, event and version. Each item of
  the batch has its own root and its own body. The system supports no other batch.
- **Entry points:** the batch applies the same way to the append, the publication and the
  publication with a due time. For a due time, each item also has its own due time and
  deadline.
- **Why:** a batch of different events locks more. Each aggregate stays locked until the
  commit, and each publication locks the consumer groups of its subscriptions. Thus one
  long transaction blocks the writers of many aggregates and consumer groups.
- **One event is the atomic boundary.** This is the intended design. An event of a
  different type in the same transaction breaks it. The developer sees that some clients
  can need it.

## Findings (Claude Code)

1. **The system does not enforce the boundary now.** Each entry point appends in the
   transaction of the caller. A client can already call `log_insert_with_retry` for
   different events in one transaction.
2. **The system needs this itself.** The saga guide publishes the event of a step and the
   `event finalized` event in one transaction. Thus a dead letter has no event of the step.
   A consumer can also confirm and publish in one transaction. A rule against mixed events
   must allow these system events, or the guide must change.
3. **What one event makes cheaper.** With the same aggregate, event and version, the batch
   can:
   - take the aggregate lock one time;
   - find the contract and its validator one time;
   - match the subscriptions one time, because they select by aggregate, event and version.
4. **What stays for each body:** the validation, the event ID, the row in the log, and for
   a publication the queued event in each consumer group and the notifications.

## Mixed events in one transaction (2026-12-04)

- The developer asked Claude Code to decide by the established pattern. Claude Code kept the
  current behavior (option A): the system allows different events in one transaction, and
  the documents state that one event is the intended boundary.
- Options B and C (reject mixed events, with an exception for the consumer events or for a
  permission role) were not built. They cost a check in each append. Revisit them when a
  client needs the rule.

## Design (Claude Code, 2026-12-04)

- **Entry points:** `log_insert_batch_with_retry`, `log_insert_and_queue_batch_with_retry`
  and `log_insert_and_queue_due_batch_with_retry`. Each is the batch form of a single entry
  point, with its roles and rules (developer: "a new set of bulk operation reflections of
  the already defined singular item interface"). The single entry points do not change.
- **Form:** typed arrays, not one JSONB array. The roots are `TEXT[]`, the bodies
  `JSONB[]`, the due times and deadlines `TIMESTAMPTZ[]`. A time in JSON text would depend
  on the time zone of the session when it has no offset (ADR C02). A NULL array of
  deadlines gives no item a deadline.
- **Result:** `OUT event_ids UUID[]`, in the order of the items. The event IDs have the
  same order.
- **System events (revised 2026-12-04).** The first build rejected the system aggregates in
  the batch append, so it needed only `writer_log`. That broke the rule above, because the
  single append accepts the system events that a client can append. Now the batch append
  has the roles of `log_insert_with_retry`, and accepts the same system events. The publish
  batches reject the system aggregates, as the single publications do.
- **Shared checks.** The checks of `log_insert_with_retry` are also in two private
  procedures, which the batch append calls:
  - `log_insert_check_event`: the checks of the aggregate, the event and the roles. A batch
    runs them once.
  - `log_insert_checked`: the schedule lock, the root, the body limit, the supplied
    version, the append and the assignment after an unpace. A batch runs it for each item.
  - `log_insert_with_retry` keeps the same code inline, because the two calls cost the
    single append about 7 % (see "Benchmark results"). The pgTAP test `batch-writes.sql`
    fails when the inline code and a procedure differ, so the two cannot drift.
- **Shared subscriptions.** `consumer_group_names_of_event` reads the subscribed consumer
  groups in name order. A publish batch reads them once and gives them to each item. A
  single publication reads them as before.
- **What stays for each item:** the lock of the aggregate, the body limit, the validation,
  the event ID and the queued events. They depend on the body, or they are a cheap repeat
  of a lock that the transaction already holds.
- **Errors stay unchanged** (ADR B03), as `tests/pgtap/write-retry.sql` requires. Thus the
  error does not name the position of the item. A wrapper that adds the position would
  change the detail of the error.
- **Retries:** the whole batch runs again after a deadlock or a lock timeout.
- **Limit:** 1000 items (SQLSTATE 54000), to bound the time that the aggregate is locked.
- **Benchmark (set before the run, 2026-12-04).** `make bench-micro STEP=batch` measures the
  server time for each event, 100 events in each operation, each operation rolled back. It
  does not measure the round trips, which a batch saves by construction.
  - The run is valid only when each control is within 0.98 to 1.02 of its reference.
  - **Shared checks:** the single append through the two private procedures, against the
    same checks inline, as before the change. The change passes when the median ratio is at
    most 1.02. Above that, the cost is recorded, and the inline form is restored if the
    cost is above 5 %.
  - **Batches:** the append and the publication of 100 events in one batch call, against
    100 single calls in the same transaction. A ratio below 1 is a saving on the server.
    The result is recorded, not judged.

## Benchmark results (2026-12-04)

`make bench-micro STEP=batch`, reports in `.agents/benchmarks/micro/batch-2026-12-04*.json`.
Each value is the median ratio of the server time for each event, with p25 to p75. Host
load 1 to 6 from other sessions.

| Run | Harness                          | Batch append / single                     | Batch publish / single             | Shared checks / inline               |
| --- | -------------------------------- | ----------------------------------------- | ---------------------------------- | ------------------------------------ |
| a   | 500 events in a round            | 0.94 (0.59–1.28), control 1.14: not valid | 0.97, control 0.99                 | 1.03, control 1.00, spread 0.84–2.01 |
| b   | 2000 events in a round           | **0.93** (0.82–1.02), control 1.02        | **0.99** (0.91–1.04), control 1.00 | 1.09, control 1.15: not valid        |
| c   | same as b                        | 0.89, control 1.04: not valid             | **0.97** (0.91–1.00), control 1.00 | **1.07** (0.95–1.18), control 0.99   |
| d   | b, with VACUUM and no autovacuum | **0.96** (0.75–1.00), control 1.01        | **0.94** (0.90–0.99), control 1.01 | 1.00, control 0.95: not valid        |

- The rounds of run a were about two periods of the CPU quota, so one quota pause decided a
  round. The harness changed only in its length and its vacuum, not in its limits.
- **Shared checks:** the one valid result, run c, is 1.07, above the limit of 5 %. By the
  rule set before the run, `log_insert_with_retry` has its checks inline again. The cost is
  likely the `search_path` setting of each lineage routine, which each call sets and
  restores. The spread is large, so the cost is not certain. The inline form costs nothing,
  and the pgTAP test keeps the code equal, so no further run is needed.
- **Batches:** the server time for each event is about 4 to 7 % lower in a batch, within
  the spread of the runs. The main saving is the round trips, which the microbenchmark does
  not measure: one call in place of one for each event.

## Tests

- `tests/pgtap/batch-writes.sql`: the order, the roots and bodies, the queued events, the
  due times, the empty batch, the rules and the failure of the whole batch.
- `tests/pgtap/write-retry.sql`: the retries of a batch and the unchanged error.
- `tests/pgtap/role-capabilities.sql`: the grants of each login.
- `tests/sdk/log.feature`: the three SDK functions.
- `tests/sdk/system-events.feature`: the bulk forms of the helpers, with contracts and
  subscriptions.
- **SDK helpers:** each system-event helper has a bulk form, for example
  `registerContracts`, that appends one batch.
- The specification is `tests/batch-writes.feature`.
