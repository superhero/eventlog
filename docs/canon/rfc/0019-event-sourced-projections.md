# RFC 0019: Deriving all state from events

2026-11-10 · Developer and Claude Code · Outcome: implemented (ADR B01)

Design discussion for aligning the code with ADR B01: system state changes are events, and
triggers project them into tables.

- **Publishing:** an appended event is queued to subscribers only when it is published;
  an event that is only appended is not queued.
- **Roles:** two writer roles, one that appends to the stream and one that publishes.
- **Consumer progress:** confirmation and finalization are events too, projected onto the
  queue.

## Answers, 2026-11-10

- **Schema versions:** stored in the schema event body, like every other value the
  projection needs.
- **Publishing:** a publication is its own event on the stream: which event was published
  to which consumer groups, as `event_id` plus an array of group names. The queue is
  projected from it.
  - Reviewer: the matching groups are resolved once, when publishing, and recorded in the
    event. A replay then rebuilds the same queue even if subscriptions changed since,
    which also removes the cross-stream ordering problem for queues (RFC 0014).
  - Subject: first proposed as the published event's own subject. Changed to a dedicated
    subject, because an `event published` event in every subject would need a contract in
    every subject, and could collide with a domain event of the same name.
- **Naming:** events are grouped by subject, named for what they are about; events are
  named for what happened, in the past tense (ADR F01).
- **Rename:** `event_stream_name` becomes `event_subject` everywhere, and the coordination
  JSON key `stream` becomes `subject` (one name per concept, ADR F01). The table
  `event_streams` keeps its name: it is the stream, the event log itself.
- **Queue events** (developer: the subject relates to the queue; the event says whether it
  was only queued or also assigned; progress gets events too). Subject
  `consumer coordination` (developer), which also replaces `event consumer coordination`
  for the subscription events:
  - `event queued`: `event_id`, `consumer_group_names` (array), once per publication;
  - `event assigned`: `event_id`, `consumer_group_name`, `consumer_id`, per group with an
    online consumer, and again on reassignment by the healing job;
  - `event confirmed` and `event finalized`: `event_id`, `consumer_group_name`,
    `consumer_id`.

  Reviewer: one publication can be assigned in one group and only queued in another, so
  queued and assigned are separate events. The assigned consumer is recorded in the event,
  so a replay rebuilds the same assignment without rerunning the ranking. Notifications
  come from `event assigned`, grouped per consumer.
- **Progress events** are appended by the consumers themselves, with the writer role.
- **Roles:** two disjoint roles. The writer appends; the publisher publishes. Both may
  append system events. Someone who needs both gets both roles. `writer_event_schema` goes.
- **Subject rename:** `event consumer coordination` becomes `consumer coordination`. It holds
  the subscription events and the queue events.
- **Consumer registration:** `consumer registered` and `consumer unregistered` also go on
  `consumer coordination`.
- **Serialized publications** (reviewer): every publication and every progress event
  appends to `consumer coordination`, and appends hold a per-subject lock until commit. All
  publications across every subject, and all consumers' progress, then wait for each
  other. This is worse than the NOTIFY commit lock (RFC 0002), which is held only at
  commit. Alternatives:
  1. no subject lock for system subjects: order comes from the published event's own
     subject lock and the per-group assignment lock; cross-subject replay order
     (RFC 0014) then matters more;
  2. lock and order `consumer coordination` per consumer group, for example by a key
     column, so unrelated groups do not wait for each other (reviewer's recommendation:
     consumer-side events only need order within a group).

  **Decision:** accept the serialization for now, prove the model, and measure the lock
  cost with `make bench` (pg_stat_statements attributes it). Revisit with 1 or 2.
  **Decision after measurement (developer, 2026-11-12):** alternative 2. Events on
  `consumer coordination` lock their consumer groups, in name order, with the same lock
  that consumer selection uses.
- **Schema events:** subject `event schemas`, events `schema registered` and
  `schema removed`.
- **Entry points:** two procedures, as today: append (writer role) and publish (publisher
  role). Role names: `writer_event_stream` and `publisher_event_stream`.

## Design

### Event catalog

| Subject                 | Event                                    | Body                                                 | Appended by                                |
| ----------------------- | ---------------------------------------- | ---------------------------------------------------- | ------------------------------------------ |
| `event schemas`         | `schema registered`                      | `subject`, `event`, `version`, `format`, `schema`    | writer, publisher                          |
| `event schemas`         | `schema removed`                         | `subject`, `event`, `version`                        | writer, publisher                          |
| `consumer coordination` | `consumer group subscription registered` | `consumer_group_name`, `subject`, `event`, `version` | writer, publisher                          |
| `consumer coordination` | `consumer group subscription removed`    | `consumer_group_name`, `subject`, `event`, `version` | writer, publisher                          |
| `consumer coordination` | `consumer registered`                    | `consumer_group_name`, `consumer_id`                 | writer, publisher                          |
| `consumer coordination` | `consumer unregistered`                  | `consumer_group_name`, `consumer_id`                 | writer, publisher                          |
| `consumer coordination` | `event queued`                           | `event_id`, `consumer_group_names`                   | publish entry point                        |
| `consumer coordination` | `event assigned`                         | `event_id`, `consumer_group_name`, `consumer_id`     | publish entry point, later the healing job |
| `consumer coordination` | `event confirmed`                        | `event_id`, `consumer_group_name`, `consumer_id`     | the consumer (writer)                      |
| `consumer coordination` | `event finalized`                        | `event_id`, `consumer_group_name`, `consumer_id`     | the consumer (writer)                      |

Note (2026-12-16): no job has the name "healing job". The assignment of waiting work
(RFC 0023) also appends `event assigned`, at a registration, a confirmation, a pacer step
(RFC 0035) or a round of the connection watcher (RFC 0057).

Initialization registers the contracts of these system events directly, because no
contract exists yet to validate the first `schema registered` event.

### Projections

Each system event has an AFTER INSERT trigger on `event_streams` that updates one table
from the event body (SOP 0004):

| Event                                             | Projection                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `schema registered`                               | Insert into `event_schemas`; the existing trigger creates the validator |
| `schema removed`                                  | Delete from `event_schemas`; the foreign key rejects a contract in use  |
| subscription registered and removed               | Insert into or delete from `consumer_groups` (as today)                 |
| `consumer registered` and `consumer unregistered` | Insert into `consumers`, or set `consumer_offline`                      |
| `event queued`                                    | Insert one unassigned `consumer_queues` row for each group              |
| `event assigned`                                  | Set `consumer_id` and the assignment time on that row                   |
| `event confirmed` and `event finalized`           | Set the matching time on that row                                       |

### Entry points

- **Append** (`writer_event_stream`; the publisher can append system events only):
  validate, lock the subject, generate the ID, insert. For `schema registered`, a BEFORE
  trigger first writes the allocated version, the normalized names and the format into the
  body. A body that already holds a version is rejected.
- **Publish** (`publisher_event_stream`): append the event, then `event queued` with the
  matching groups (an empty array when no group matches), then one `event assigned` for
  each group that has an online consumer. Then notify each assigned consumer once, with
  its groups as the seventh element.
- Both record failures as today (ADR B03).

### Removed

`event_schemas_insert_with_failure_logging`, `consumer_register`, `consumer_unregister`,
the role `writer_event_schema`, the UPDATE triggers on `event_schemas`, the
`schema_validator_deleted` notification, `event_schemas_clear_cached_validator` and the
daily cache expiry (ADR D02).

### Proposals to confirm

- **P1, versions are never reused.** If version 3 is removed, the next registration must
  not get version 3 again. Otherwise, another session's cached validator for version 3 can
  validate events against the old contract. A small table keeps the highest version ever
  allocated for each subject and event. Implemented as `event_schemas_allocated_versions`.
  A trigger on `event_schemas` updates it, so owner fixtures that insert directly also
  count.
- **P2, consumers supply their own UUID** in `consumer registered`. An append returns only
  the event ID, so a generated consumer ID cannot reach the consumer.
- **P3, projected times come from the event.** The assignment, confirmation and
  finalization times are taken from the timestamp in the event's `uuidv7` ID, not from
  the clock at projection time. A replay then rebuilds the same times.
  - Developer asked whether `clock_timestamp()` gives the commit time. It does not: the
    trigger runs in the same transaction as the insert, so both sources give the insert
    time. Only the ID's time survives a replay. The commit time is known only after commit
    (RFC 0014). The ID's timestamp has millisecond precision.
- **P4, only the assigned consumer can confirm or finalize.** The projection updates the
  queue row only when `consumer_id` matches the assignment. If no row matches, it raises
  an error, so the append fails and the failure is recorded. It also rejects a second
  confirmation, and a finalization before a confirmation.
  - Developer asked how to guard it. A check of body values gives consistency, not
    identity, because any writer can put any `consumer_id` in a body. Proposal: each event
    records the login role (`SESSION_USER`) in a column of `event_streams`. A
    `consumer registered` projection stores that login with the consumer. Progress events
    are accepted only from the same login.
  - Accepted. The column is named `pg_session_user`, after PostgreSQL's own name for the
    value. `event_failures.pg_user_role` becomes `pg_session_user` too.

### Answers after step 3 (developer, 2026-11-11)

1. **Bootstrap through the stream:** accepted. The validation trigger is added only after
   the first contract events, and later by an event of its own. The foreign key may be
   deferrable if benchmarks show no extra cost. Structure from events: ADR B04, RFC 0020.
2. **Version allocation:** the table of allocated versions is maintained by the
   `schema registered` projection. `event_schemas_insert` is removed; fixtures register
   contracts through events.
3. **Returned version:** the append returns only `event_id` and `error`, and the writer
   roles cannot read `event_streams`. Consumers have the same gap for large
   notifications. Answer: a separate role `reader_event_stream` with
   `event_read(event_id)`. It is not granted to the other roles. Roles are granular
   building blocks, and each login gets the ones its user needs (ADR C04).
4. **Unregistration identity:** only the login that registered a consumer can unregister
   it.
5. **Restart:** a new registration from the same login brings the consumer back online.
   Another login gets an error.

### Step 4 implementation notes (reviewer, 2026-11-11)

- The publish procedure selects the consumer with `consumer_queues_select_consumer`, then
  appends `event assigned`. The queue table has no assignment trigger.
- The append entry point rejects `event queued` and `event assigned`. Only a publication
  appends them, so a writer cannot forge a queue or an assignment.
- The notification form is chosen once for each event, from the recipient with the
  longest list of groups. All recipients then get the same form.
- Confirmation and finalization share one projection function, with one trigger for
  each event.
- **Measured cost** (`make bench PROFILE=capacity`, one run before and one after, against
  step 3; reports `.agents/benchmarks/capacity/fk-deferrable.json` and
  `step4-queue-events.json`). Throughput ratio, after / before:

  | Workload                     | 1 writer | 2 writers | 4 writers |
  | ---------------------------- | -------- | --------- | --------- |
  | append only (unchanged path) | 0.89     | 0.95      | 0.96      |
  | publish, no subscriptions    | 0.75     | 0.60      | 0.69      |
  | publish, one group           | 0.53     | 0.54      | 0.54      |
  | publish, fan-out             | 0.50     | 0.50      | 0.51      |
  | publish, history 10000       | 0.90     | 0.88      | 0.92      |

  - With one writer, the cost comes from the extra appends: each publication now appends
    two or more events, and each is validated, locked and inserted.
  - With 4 writers, pg_stat_statements attributes about 83 percent of publication time to
    waiting for the `consumer coordination` subject lock (one-group workload). p95 latency
    rises from about 3 ms to about 55 ms.
  - This is the serialization accepted above. Alternatives 1 and 2 remain open.
- **Group locks, measured** (`step4-group-lock.json` against `step4-queue-events.json`):
  throughput ratio median 0.97, range 0.82 to 1.03, inside the spread of most workloads.
  No gain is visible, because every capacity workload subscribes all groups to all
  subjects, so all publications share their groups. The QA probe shows that publications
  to unrelated groups no longer wait. A workload with distinct groups per writer is
  needed to measure that.

### Defect found in step 5 (reviewer, 2026-11-12)

- A registration that rolls back releases its version. The next registration gets the same
  version and validator name. The session that used the rolled-back contract kept its
  cached reference, so it validated later events against the wrong contract. The daily
  expiry had limited this before; this design removed it.
- Fix: the validator creation records the name and its transaction in the session. Until
  that transaction ends, validation of the name in that session uses no cache; after it
  ends, the cached entries for the name are dropped once. Other sessions never see an
  uncommitted validator. Probe: `qa/write-api.js`, rollback and savepoint cases.

### Publication cost and distinct groups (2026-11-17)

- **Developer:** benchmark what makes a publication cheaper. One `event assigned` for each
  publication changes the model: a replay that leaves out or changes one group's
  assignment must then insert a modified event in its place. Still worth a look.
- **Distinct groups** (`publish-distinct-groups`: 4 groups, one subject each, each writer
  on its own subject; report `b16-distinct-groups`). Median at 1 / 2 / 4 writers:

  | Workload          | Publications per second | p95              | Lock share     |
  | ----------------- | ----------------------- | ---------------- | -------------- |
  | One group, shared | 415 / 289 / 409         | 2.2 / 53 / 56 ms | 41 / 84 / 85 % |
  | Distinct groups   | 439 / 350 / 269         | 1.9 / 69 / 89 ms | 39 / 52 / 64 % |

  - No gain. The database uses 94 to 100 % of its 0.5 CPU in every workload, even with one
    writer, and is throttled for seconds in each 5 s window. A lock wait is often a wait
    for a holder that the CPU quota stopped.
  - The lock waits remain with distinct groups: each group's confirmations take the same
    group lock as its publications.
  - At 0.5 CPU, this setup cannot measure the group locks. That needs a database with more
    CPU than the load uses. Deferred to the RDS checks (2026-11-29).
- **Where a publication spends its time** (`b15` and `b16`, pg_stat_statements, 1 writer):

  | Part                             | No subscriptions | One group | Fan-out    |
  | -------------------------------- | ---------------- | --------- | ---------- |
  | Whole publication                | 0.13 ms          | 1.5 ms    | 7.2 ms     |
  | Empty `event queued`             | 0.05 ms          |           |            |
  | Contract validation, each append | 0.008 ms         | 0.008 ms  | 0.008 ms   |
  | Group lock, with waits           |                  | 0.60 ms   | about 7 ms |

  - **Validation of internal events:** under 2 % of a publication. Not worth a change.
  - **Empty `event queued`:** 40 % of a publication without subscriptions. Leaving it out
    also removes a fact from the log: that the event was published and no group matched.
    Without it, the publication looks like a plain append. A decision, not only a speed-up.
  - **One `event assigned` for each publication:** saves three inserts of about 0.1 ms in
    fan-out, about 4 % of the publication. Below the variation between runs.
  - Most of the time with consumers is lock waits between publications and confirmations
    of the same group, made longer by the CPU quota.
- **Developer:** leave out the empty `event queued`: it adds noise and space, and nothing
  needs it. Build and measure one `event assigned` for each event.
- **Implemented** (`f526748`): a publication without a matching group appends only the
  event. `event assigned` now has `consumer_group_names` and `consumer_ids`, with the
  consumer of each group at the same position. The kernel locks the listed groups, as for
  `event queued`. A replay that changes one group's assignment must insert a modified event
  in its place.
- **Measured** (`b17-one-assigned` against `b18-before-one-assigned`, the commit before,
  run after it). Median at 1 / 2 / 4 writers, after / before:

  | Workload                  | Ratio              | What changed for it                  |
  | ------------------------- | ------------------ | ------------------------------------ |
  | No subscriptions          | 1.33 / 1.49 / 1.67 | no `event queued`                    |
  | Fan-out (4 groups)        | 1.24 / 1.06 / 1.24 | one `event assigned` instead of four |
  | One group                 | 0.95 / 0.91 / 1.17 | one `event assigned`, as before      |
  | History, 1,000,000 rows   | 0.95 / 0.92 / 0.97 | one `event assigned`, as before      |
  | Lifecycle, 1,000,000 rows | 0.98 / 0.94 / 1.00 | one `event assigned`, as before      |
  | Unassigned (no consumers) | 0.97 / 0.92 / 0.95 | nothing appended, as before          |

  - Fan-out gains more than the estimate of 4 %. The lock calls did not change (16 for
    each publication): one append that names four groups takes four locks. The appends for
    each publication, with its four confirmations, went from 10 to 7. The database is
    limited by its CPU, so fewer appends give more publications. The average lock wait at 4
    writers fell from 3.2 to 2.6 ms, because transactions end sooner.
  - The estimate was wrong because it divided the saved time by the whole publication time
    (7.2 ms), which is mostly waits. The base must be the CPU work, about 1 to 1.5 ms. In
    this setup, statement times include waits for the CPU quota and for locks.
  - The after runs of fan-out range from 110 to 177. The gain is probably between 6 and
    24 %, and positive at each number of writers.
  - With one group, the number of appends is the same, and the new body costs a little
    more to build and to project. History at 2 writers and lifecycle at 2 writers do not
    overlap with the runs before (599 to 628 against 661 to 687, 572 to 576 against 598 to
    613), so a cost of about 5 % is probable there.
- **Developer:** merge the two events. `event queued` carries the consumers of its own event.
- **Implemented** (`f3aa364`): a publication chooses the consumers of its event before it
  appends `event queued`. `consumer_ids` lists the consumer of each group, or null, at the
  positions of `consumer_group_names`. It is left out when no consumer is free. The queue
  row is inserted with its consumer. `event assigned` remains for older waiting work. After
  the choice, the lookup of newer waiting work is left out (RFC 0023).
- **Measured** (`b19-queued-carries-consumers` against `b20-before-queued-carries`, the
  commit before, run after it). Median at 1 / 2 / 4 writers, after / before:

  | Workload                           | Ratio              | Appends for each publication, after / before |
  | ---------------------------------- | ------------------ | -------------------------------------------- |
  | No subscriptions (control)         | 1.01 / 0.94 / 0.91 | 1 / 1                                        |
  | Unassigned, no consumers (control) | 0.98 / 0.94 / 0.96 | 2 / 2                                        |
  | One group                          | 1.14 / 1.00 / 1.41 | 3 / 4 at 1 writer, 4 / 4 at 2 and 4          |
  | Fan-out (4 groups)                 | 1.33 / 1.39 / 1.21 | 6 / 7 at 1 writer, 7 / 8 at 2 and 4          |
  | History, 1,000,000 rows            | 1.20 / 0.97 / 0.98 | 3 / 4 at 1 writer, 4 / 4 at 2 and 4          |
  | Lifecycle, 1,000,000 rows          | 1.12 / 1.09 / 0.94 | 4 / 5 at 1 and 2 writers, 5 / 5 at 4         |

  - The controls, whose path did not change, are 2 to 9 % lower: the before runs had a
    slightly faster machine.
  - The gain follows the appends. A publication saves its `event assigned` only when a
    consumer of the group is free. With 2 or more writers, the consumers are usually busy,
    so the event waits, and the confirmation that frees the consumer appends
    `event assigned` for it. Then the appends do not change, and neither does the rate.
  - Fan-out gains at every writer count. At least one of its four groups usually has a
    free consumer.
  - The after runs vary more (one group at 4 writers: 435 to 739). Only fan-out, and one
    group, history and lifecycle at 1 writer, do not overlap with the before runs.
- **Open, next candidate:** under load, a cycle is the event, `event queued`,
  `event confirmed` and `event assigned`. The confirmation and the next assignment of the
  same consumer happen in one call, so `event confirmed` could carry that assignment. Not
  built.
- **Developer:** rejected. Each event must map to one easy outcome. `event confirmed` with
  an assignment would confirm one row and assign another, depending on an optional part.
  `event queued` with consumers still has one outcome: the rows of one event.
