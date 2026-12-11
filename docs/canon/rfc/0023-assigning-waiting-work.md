# RFC 0023: Assigning waiting work

2026-11-17 · Developer and Claude Code · Outcome: event-driven assignment, implemented

Follows RFC 0021: work that waits without a consumer.

## Problem

A queue row waits without a consumer when its event is published while no consumer of the
group is online, or when an unregister releases it. Nothing assigns the row later, and no
list shows it.

## Discussion

- **Developer:** a list must show waiting work, with the same conventions as the other
  lists. Then the waiting work must be assigned.
- **Developer, first design (dblink assigner):** when work cannot be assigned, open a dblink
  connection that loops with a 1 s sleep. It waits for a consumer of the group to come
  online, assigns the oldest row, notifies, waits for the confirmation, then assigns the
  next row.
- **Claude Code:** listed six problems. The developer answered each one:

  | Problem                                                         | Answer                                                                                                                  |
  | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
  | The loop has no owner after a disconnect, a crash or a restart. | Start it again from a trigger at start-up.                                                                              |
  | It starts even if the publication rolls back.                   | Start it after the commit. A loop without work ends.                                                                    |
  | Each publication starts a loop.                                 | Allow one assigner: a lock, or events that record when it starts and ends, with a projection that it reads at start-up. |
  | A notification is sent only at commit.                          | A fact: the loop commits after each assignment.                                                                         |
  | A 1 s sleep is polling. It holds a connection.                  | A fact. Start the loop when a consumer comes online, not when work cannot be assigned.                                  |
  | The dblink loopback is not verified on RDS.                     | A premise. Verify it first.                                                                                             |

  None of these answers is wrong. PostgreSQL has no start-up trigger, so a restart needs a
  login event trigger (PostgreSQL 17 and later) or an external start.
- **Claude Code, second design (event-driven):** assign at the moments that the loop waits
  for. A registration assigns the oldest waiting row to the new consumer. A confirmation
  assigns the group's next waiting row to the same consumer. A consumer that does not
  confirm gets nothing more, and its row shows in the unconfirmed list.
- **Developer:** the event-driven design is better. Confirmation, not finalization, is the
  right moment: a confirmed event was accepted.
- **Developer:** a group keeps strict FIFO order. A new publication waits when the group
  already has waiting work.

## Outcome

Event-driven assignment. Why:

- **No process to keep alive.** Each assignment runs in the transaction of the event that
  causes it: a publication, a registration, a confirmation or an unregister. A rollback
  removes both. A restart needs no recovery.
- **No polling.** Work moves when something happens, not on a timer. No connection waits.
- **No dblink.** The design does not depend on the RDS loopback.
- **The same pacing.** One row, then the confirmation, then the next row.
- **Replay.** Each assignment is an `event assigned` in the stream, like today.

## Rule (confirmed by the developer)

FIFO and pacing together give one rule: a consumer gets new work in a group only when it has
no unconfirmed work there.

1. Every queue row starts as waiting.
2. After a publication, a registration, a confirmation or an unregister, the group's oldest
   waiting rows go to its free online consumers. A free consumer has no unconfirmed work in
   the group. The ranking is as today: oldest last confirmation first.
3. An unregister releases the consumer's unconfirmed rows to the waiting queue in their
   original order, then step 2 runs.

Consequences:

- Today, a publication assigns its event to a busy consumer when no consumer is free. Under
  this rule, the event waits.
- A consumer that crashes without unregistering blocks only one row in each group.
- The capacity workloads do not confirm. They must confirm, or every publication after the
  first waits.

## Waiting list

Implemented: `consumer_queue_read_unassigned`, for `reader_consumer_queue`. It lists rows
without a consumer, oldest publication first, with the latency since the publication. The
table has no time of queueing, so the latency comes from the UUIDv7 event ID. A released
row keeps its place, so the order is the FIFO order of the rule. Filters by subject and
group, with three partial indexes.

## Implementation (2026-11-17)

- `consumer_queues_assign_waiting` gives each group's oldest waiting rows to its free
  consumers. A publication, `consumers_register`, `consumers_confirm` and
  `consumers_unregister` call it. Registration and confirmation have their own entry points
  (`…_with_failure_logging`), and the append entry point rejects both events, as it does
  for unregister. The kernel append cannot call lineage code.
- An event assigned to one consumer in two groups at different times gives one
  notification for each group (SOP 0010).
- The capacity consumers now confirm each notification. The seed gives unconfirmed rows to
  a crashed consumer, because they stop new work to their consumer.

## Benchmark (2026-11-17)

`PROFILE=capacity ONLY=` the publication, lifecycle and unassigned read workloads, at
1,000,000 rows of history. Median per second at 1 / 2 / 4 writers:

| Workload                   | Before (`b13`)     | 1: waiting first (`b12`) | 2: consumer first (`b14`) | 3: by caller (`b15`) |
| -------------------------- | ------------------ | ------------------------ | ------------------------- | -------------------- |
| No subscriptions (control) | 2453 / 2581 / 1992 | 2428 / 2300 / 1771       | 2329 / 2314 / 1777        | 2471 / 2404 / 1778   |
| Unassigned (4 groups)      | 720 / 1477 / 1340  | 471 / 440 / 457          | 1358 / 1279 / 1138        | 1572 / 1354 / 1226   |
| One group                  | 508 / 484 / 494    | 461 / 387 / 561          | 394 / 427 / 407           | 452 / 360 / 510      |
| Fan-out                    | 137 / 130 / 133    | 122 / 101 / 151          | 77 / 124 / 145            | 111 / 103 / 109      |
| History                    | 829 / 755 / 848    | 744 / 631 / 830          | 659 / 669 / 800           | 773 / 679 / 741      |
| Lifecycle                  | 616 / 599 / 581    | 651 / 587 / 534          | 598 / 520 / 458           | 636 / 577 / 526      |
| Unassigned list read       | 3503 / 4029 / 3491 | 3718 / 4200 / 3491       | 3603 / 4027 / 3486        | 3737 / 4349 / 3564   |

- **1, waiting first:** the lookup of the oldest waiting row took 0.26 ms in the unassigned
  workload, four times for each publication, inside the group locks. In the 1,000,000-row
  workloads it took 0.01 ms. Probably a plan from the statistics of an empty table. Not
  verified with EXPLAIN.
- **2, consumer first:** the unassigned workload recovers. Workloads with consumers check a
  consumer three times for each publication instead of once.
- **3, by caller (implemented):** a publication knows that work waits, so it checks a free
  consumer first. Registration, confirmation and unregister check the waiting work first,
  and stop when nothing waits. Geometric mean against before: 0.96 (0.74 to 2.18).
- The control, whose code did not change, varies by up to 11 %. Only fan-out is lower
  beyond that, by 18 to 20 %: each confirmation now looks for waiting work, and fan-out
  has four groups and eight consumers.
- The first baseline (`b11`) is not used: formatting and lint ran during two of its
  repetitions.
- Not measured: the 10,000,000-row sizes. The full `PROFILE=history` run is still to do.
- **Small gain, done with RFC 0019 (`f3aa364`):** after a publication assigns its own new
  event, nothing older waits in that group, so the next lookup of waiting work is skipped.

Reports: `.agents/benchmarks/history/b11` to `b15`.
