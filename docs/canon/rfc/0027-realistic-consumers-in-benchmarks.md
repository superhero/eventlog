# RFC 0027: Realistic consumers in the capacity benchmark

2026-11-23 · Developer and Claude Code · Outcome: implemented

Follows RFC 0026, section 9. The developer asked for benchmarks that reflect real use, and
for a fix of the two open points: the capacity benchmark cannot run, and a closed
consumer's work can stay stuck in a quiet group.

## Findings

Read from `qa/capacity.js`, its seed and the assignment code.

1. **Stand-in consumers.** The seed registers consumers as stand-in connections. The
   benchmark confirms for them as the owner, through the private `consumers_confirm`, and
   finalizes through the private connection parameter. So it skips the retries and
   failure records of the entry points. All consumers share one listener connection. The
   consumer connections log in as the owner. Stand-ins that are not on a live process are
   closed by the first assignment (RFC 0026).
2. **Identities are made at run time.** A consumer ID is the ID of its connection (ADR B05),
   so a real consumer gets a new ID in each run. The seeded history refers to the IDs from
   the seed.
3. **The seeded unfinished work is a state that cannot occur.** Half of it belongs to a
   "crashed consumer" that has queue rows only: no consumer row and no connection row. The
   check never finds it, so its unconfirmed work stays forever. In real use, a live
   consumer has at most one unconfirmed event in each group (RFC 0023). A closed
   consumer's unconfirmed work is released at the next assignment in the group.
4. **Consumer rows grow with each restart.** Each new connection is a new consumer, and
   rows stay. The consumer selection (lineage 0017) and the check (0063) filter
   `consumer_offline IS NULL` after a scan of the primary key `(consumer_group_name,
   consumer_id)`, so they visit every offline row of the group. The `connection closed`
   projection (0061) updates consumers by `consumer_id`, which no index starts with. On
   PostgreSQL 18, a skip scan of the primary key can serve it, so its cost is not known.
   The seed has no offline consumers, so no benchmark shows any of this.
5. **Stuck work in a quiet group.** The check releases work only in the group that it
   assigns. If a group gets no new events and no consumer calls, its free consumers wait
   while a closed consumer holds the group's work.
6. **The overall cost of the check is not known.** In `make bench-micro`, a publication with
   its confirmation gave bimodal times (RFC 0026).

## Plan

### 1. Consumers on their own connections

- A new login `capacity_consumer`, with the role that SOP 0010 names for consumers.
- Each consumer follows SOP 0010 on one connection:
  1. Identify with `connections_identify`. Adoption (2) comes first.
  2. LISTEN on its own channel.
  3. Register with `consumers_register_with_failure_logging`.
  4. Confirm with `consumers_confirm_with_failure_logging`.
  5. Finalize with `event_streams_insert_with_failure_logging`.
- The shared listener, `confirmSql` and `standInConnections` go out of `qa/capacity.js`.
- The consumers register before the warm-up. So the warm-up includes their first appends.

### 2. Seeded history for a long-lived consumer

The history workloads measure a consumer with a long history (RFC 0021). A real consumer
gets a new ID, so it would have no history. Two ways to keep the history:

|                | How                                                                     | Cost for each measurement     |
| -------------- | ----------------------------------------------------------------------- | ----------------------------- |
| Adopt (chosen) | The owner points the seeded connection row at the consumer's connection | One update for each consumer  |
| Rewrite        | Move the seeded history to the new IDs                                  | Up to 10,000,000 updated rows |

- Adoption runs in SQL, before the consumer's connection makes any call except
  `pg_backend_pid()`. It copies `backend_start` from `pg_stat_activity` in the same
  statement: through JavaScript, the time loses its microseconds, and
  `connections_identify` would then register a new connection.
- The harness then asserts that `connections_identify` returns the seeded ID. Without
  this check, a failed adoption would silently measure a consumer without history.
- Adoption re-uses a process ID and start time pair, which ADR B05 says never happens. It
  is a benchmark fixture only, like the stand-ins. The writes after it are the real ones.

### 3. A seed that is a steady state

For each group:

- **Live consumers**, adopted as in 2. They start free.
- **Old consumers** that closed: the connection row, a `connections_closed` row, and
  offline consumer rows. They hold finalized and confirmed work, as after a restart.
- The seed writes these rows directly, with triggers off, as the projections would:
  - `connections_closed.connection_closed` equals each `consumer_offline`;
  - every closed connection has a `connections` row;
  - each `consumer_online` is before its `consumer_offline`.

  Triggers off also skips the foreign-key checks, so the seed checks these itself.
  `connections` and `connections_closed` join the `VACUUM (FREEZE, ANALYZE)` list.
- **Unconfirmed work** only where it can exist:
  - publish and lifecycle workloads: none, so the live consumers are free;
  - the unconfirmed list: one row for each live consumer, as busy consumers;
  - a stuck-work case, `unconfirmed-read-history-1000000-stuck-5000`: 5,000 unconfirmed
    rows of the closed consumer. A read workload connects no consumers, so no assignment
    checks the group. With live consumers, the first registration would release the rows,
    and would exceed the writer's statement timeout;
  - the unassigned list: waiting work without a consumer, as today.
- The `unconfirmed-read-*-unfinished-100000` case is dropped: it cannot occur.
- A new size: offline consumers for each group, 0, 1,000 and 100,000, in new workloads
  `publish-churn-1000`, `publish-churn-100000` and `lifecycle-churn-100000`.

### 4. Close the quiet-group gap

When a check records a closure, it also assigns in the other groups that hold unconfirmed
work of that connection. The check of each of those groups releases the work, and gives it
to a free consumer.

- **One worklist.** `consumer_queues_assign_waiting` keeps a list of groups, and a set of
  the groups that it visited. A group is never visited twice in one call. Advisory locks
  are re-entrant, so a second visit would take the lock again and start with empty
  `chosen_events` and `chosen_consumers`. It could give a consumer two unconfirmed events,
  or record two `event assigned` events for one row.
- **No published event in an added group.** An added group runs only the waiting-work
  path, without the `published_event_id` filter. Otherwise the published path gives the
  published event to a group that does not subscribe to it, and hides newer waiting work.
- **No nested call.** `consumer_queues_release_closed` only returns the closures that it
  recorded. The worklist adds their groups. So the `none` variant (6) also removes the
  added groups.
- **Locks.** The added groups are taken with `consumer_group_try_lock` (kernel, revoked from
  PUBLIC). A busy group is skipped, so the closing transaction never waits. But it holds
  each added lock until commit, so writers in those groups wait for it. That happens only
  when a closure is found.
- **What stays open:**
  - A skipped group keeps the work until its own next assignment. After the closure
    commits, the consumer is offline in every group, so no other group finds it again.
  - A consumer in one group only, in a group without events, is found only at the next
    registration or event there. A restarted consumer registers again, so this happens
    only when it does not come back.
  - The review proposed an entry point that an idle consumer calls on a timer. The
    developer rejected it: the design is event-driven, with no poll. The recovery
    workloads (5) show how often these cases matter.
- **Indexes**, decided from the churn workloads, before and after, with EXPLAIN:
  - a partial index on `consumers (consumer_group_name, consumer_id)` where
    `consumer_offline IS NULL`, for the selection and the check;
  - `consumers (consumer_id)` only if EXPLAIN shows that the skip scan does not serve
    the closure update. It adds a write to every registration.
- **Tests first.**
  - pgTAP: a closure found in group A releases and assigns the work in group B. A group
    is not visited twice. An added group does not get the published event.
  - JavaScript probe: a busy group B is skipped, and its work is released at its next
    assignment.
  - `qa/connections-closed.js` changes: writer B now waits for writer A when A finds the
    closure and B's group holds the closed consumer's work.

### 5. Recovery workloads

A consumer confirms an event when it takes it (SOP 0010). Confirmed work stays with a
closed consumer, so a crash after the confirmation is not recovered. That is the design:
the restarted consumer reads its confirmed work (SOP 0010, step 8). So a crashed consumer
must hold unconfirmed work to be recovered.

- `recover-crash`: one group, two consumers, the whole lifecycle. Consumer X holds one
  notification without confirming it. Then its process ends.
- `recover-quiet-group`: consumer X in groups A and B, consumer Y in group B, and consumer Z
  in group A, so that A keeps a live consumer. X holds
  unconfirmed work in B. Then its process ends. Publications go to A only.
- Two ways to end the process, each a measurement:
  - the owner calls `pg_terminate_backend(pid, 5000)`, which waits until the backend is
    gone;
  - the harness destroys the client socket, as a crashed client process does.

  A host or network failure leaves the backend open. RFC 0026 lists it as not detected.
- Each reports:
  - the time from the end of the process to the finalization of its work by another
    consumer;
  - the throughput before and after;
  - that no event is lost.
- The harness expects the ended connection:
  - `connect()` does not stop the run on its error;
  - the drain expects two notifications for the recovered event;
  - the ended consumer's failed call is counted on its own, not as a consumer error.
- `recover-quiet-group` runs before and after step 4. Before, the work stays stuck until
  the drain deadline, and the report says so.

### 6. The overall cost of the check

- A `VARIANT=check|none` option, passed through the `make bench` target.
- `none` replaces `consumer_queues_release_closed` in the copied database with one that
  returns no consumers. One shared module provides it for `qa/capacity.js` and
  `qa/microbench.js`.
- The two variants alternate as A, B, A over the repetitions (SOP 0006, step 6).
- Workloads: `publish-single-group`, `publish-fanout`, `lifecycle-history-1000` and the
  churn workloads. Database CPU for each event is the main figure.
- `qa/microbench.js` builds its design A from the lineage text. Step 4 changes that text,
  so the guard there is updated in the same step.

### 7. Comparability

Earlier capacity reports used the private confirmation and stand-ins. They are not
comparable. The `none` variant of the first run is the new baseline. The seed hash
changes, so new templates are built.

### 8. Order

1. Steps 1 to 3: the benchmark tooling. `make bench` (smoke) must pass.
2. Step 6: baseline, with the check and without it.
3. Step 5: the recovery workloads, before the fix.
4. Step 4, test-first, with the churn workloads before and after each index.
5. The recovery and churn workloads again.
6. Documents: SOP 0006 and SOP 0010, ADR B05, RFC 0026 section 9, feature scenarios, and
   the open items.

Each step is committed after `make check`. No checks run during a benchmark.

### 9. Limits and risks

- Memory: consumers already have their own connections, so the number of plv8 backends
  does not change. The database has 1 GiB, 128 processes, and 100 connections at most.
  The largest workload uses about 15 connections.
- Validity limits stay as they are (SOP 0006). The recovery workloads report times without
  a limit. A limit is set in the feature file before a run, never after.
- Adoption writes a projection directly as the owner. It is used only by the benchmark.
- Later, not in this RFC: `tcp_keepalives_*` and `client_connection_check_interval` let the
  server end the backend of a client on a failed host. The check would then find it. Both
  are RDS parameters.

## Results

### Steps 1 to 3 (2026-11-23)

- `make bench` (smoke) passes with consumers on their own connections. Each consumer
  adopts its seeded connection, and the harness asserts the ID. It confirms and finalizes
  through the entry points. The smoke profile now includes `publish-churn-1000`.
- The seed asserts that the closed and offline rows match their projections, and that a
  live consumer has at most one unconfirmed event.
- One run of the new large workloads, host load 10 to 12 from other sessions:

  | Workload                                            | Writers 1, 2, 4: database CPU for each event (ms) |
  | --------------------------------------------------- | ------------------------------------------------- |
  | `publish-history-100` (smoke, no offline consumers) | 3.0, 2.8                                          |
  | `publish-churn-1000` (smoke)                        | 4.2, 2.5                                          |
  | `publish-churn-100000`                              | 14.8 to 15.9, 14.3 to 22.0, 23.6 to 26.1          |
  | `lifecycle-churn-100000`                            | 13.7 to 16.2, 14.8 to 18.3, 26.0 to 32.0          |

- Finding 4 is confirmed. With 100,000 offline consumers, the check's query costs 6.2 ms
  for each call and the consumer selection 6.6 ms. Together, they take about two thirds of
  the server time of a lifecycle.
- One run failed once in the warm-up of `lifecycle-churn-100000` at 4 writers: one
  confirmation did not succeed. The error was not recorded, so the assertion now prints
  the errors. The workload then passed three repetitions. A later failure printed the
  cause: the 1 s statement timeout, under host load 10 to 13 (step 4 results).

### Step 6: the overall cost of the check (2026-11-23)

`make bench PROFILE=capacity VARIANT=check,none`, 3 repetitions, host load 8 to 12 from
other sessions. Database CPU for each event (ms), the three runs of each variant:

| Workload                 | Writers | check            | none             | Median ratio |
| ------------------------ | ------- | ---------------- | ---------------- | ------------ |
| `publish-single-group`   | 1       | 2.8, 2.1, 2.5    | 2.5, 2.4, 2.8    | 1.01         |
| `publish-single-group`   | 4       | 3.6, 3.3, 3.9    | 3.7, 3.6, 2.4    | 1.02         |
| `publish-fanout`         | 1       | 8.7, 9.1, 7.1    | 6.2, 6.4, 6.3    | 1.38         |
| `publish-fanout`         | 4       | 9.6, 9.6, 6.8    | 10.2, 7.7, 7.8   | 1.22         |
| `lifecycle-history-1000` | 1       | 2.8, 3.6, 2.4    | 3.2, 2.3, 2.3    | 1.20         |
| `publish-churn-1000`     | 1       | 2.1, 2.5, 2.2    | 2.2, 1.8, 2.6    | 0.99         |
| `publish-churn-100000`   | 1       | 12.2, 13.3, 13.4 | 5.4, 6.7, 7.5    | 1.98         |
| `publish-churn-100000`   | 4       | 20.4, 20.2, 21.1 | 12.0, 12.9, 15.8 | 1.58         |
| `lifecycle-churn-100000` | 1       | 13.7, 12.8, 14.8 | 7.0, 7.2, 9.0    | 1.91         |
| `lifecycle-churn-100000` | 4       | 27.5, 22.6, 35.6 | 13.6, 16.0, 17.1 | 1.72         |

- A difference counts only when all check runs lie outside the range of the none runs
  (SOP 0006). That holds for the churn workloads with 100,000 offline consumers, and for
  `publish-fanout` with 1 writer: four groups, so four checks for each publication.
- In a small group, the check is within the noise of this machine.
- With 100,000 offline consumers, the check about doubles the database CPU for each event.
  The partial index in step 4 is measured against this.

Report: `.agents/benchmarks/capacity/rfc0027-step6-baseline.json`.

### Step 5: recovery, before step 4 (2026-11-23)

3 repetitions of each variant. Time from the end of the consumer process to the
finalization of its held event by another consumer:

| Workload                        | check            | none          |
| ------------------------------- | ---------------- | ------------- |
| `recover-crash-terminate`       | 115, 128, 117 ms | not recovered |
| `recover-crash-socket`          | 21, 20, 28 ms    | not recovered |
| `recover-quiet-group-terminate` | not recovered    | not recovered |
| `recover-quiet-group-socket`    | not recovered    | not recovered |

- In one group, the check recovers the work at the next publication. With
  `pg_terminate_backend`, the backend took about 100 ms to leave `pg_stat_activity`. With
  a closed socket, it took 1 to 14 ms.
- Finding 5 is confirmed: the work held in the quiet group is never recovered.
- Without the check, the dead consumer is still picked in group 0, so the quiet-group
  workload stops: no event is finalized after the end, and the writer's call fails after
  5 s.
- The workload has a third consumer in group 0, so that group keeps a live consumer.

Report: `.agents/benchmarks/capacity/rfc0027-step5-before-fix.json`.

### Step 4: after the fix and the index (2026-11-23)

Same workloads and variants, host load 10 to 13 from other sessions. The run stopped in
the third repetition: in `publish-fanout` without the check, at 4 writers, one confirmation
and four writer calls exceeded the 1 s statement timeout. The database has 0.5 CPU, so the
load from other sessions is the probable cause. Two repetitions of the recovery and churn
workloads completed.

Recovery, time from the end of the consumer process to the finalization of its held event:

| Workload                        | check, before the fix | check, after the fix | none          |
| ------------------------------- | --------------------- | -------------------- | ------------- |
| `recover-crash-terminate`       | 115, 128, 117 ms      | 120, 118 ms          | not recovered |
| `recover-crash-socket`          | 21, 20, 28 ms         | 92, 15 ms            | not recovered |
| `recover-quiet-group-terminate` | not recovered         | 158, 156 ms          | not recovered |
| `recover-quiet-group-socket`    | not recovered         | 72, 29 ms            | not recovered |

Database CPU for each event (ms), with 100,000 offline consumers in the group:

| Workload                 | Writers | check, no index  | none, no index   | check, index | none, index |
| ------------------------ | ------- | ---------------- | ---------------- | ------------ | ----------- |
| `publish-churn-100000`   | 1       | 12.2, 13.3, 13.4 | 5.4, 6.7, 7.5    | 4.0, 2.8     | 3.1, 2.5    |
| `publish-churn-100000`   | 4       | 20.4, 20.2, 21.1 | 12.0, 12.9, 15.8 | 4.7, 4.4     | 5.0, 3.2    |
| `lifecycle-churn-100000` | 1       | 13.7, 12.8, 14.8 | 7.0, 7.2, 9.0    | 5.0, 4.4     | 4.0, 4.2    |
| `lifecycle-churn-100000` | 4       | 27.5, 22.6, 35.6 | 13.6, 16.0, 17.1 | 5.4, 8.0     | 4.8, 3.5    |

- The quiet group now recovers at the next publication in the other group.
- With the `consumers_online` index, 100,000 offline consumers cost 3 to 5 times less. The
  check then costs about as much as without it. The index results lie outside the range
  of both earlier runs (step 1 and step 6), so the difference is real (SOP 0006).
- The workloads without offline consumers were slower in both variants than in step 6.
  The load was higher, and the check and none runs overlap, so no change is shown there.
- The closure update (lineage 0061) uses the new index. A pgTAP test plans it with 20,000
  offline consumers, and the plan reads `consumers_online`.

Report: `.agents/benchmarks/capacity/rfc0027-step4-after-fix.json`.

### Open

~~Step 4 has two repetitions, not three. Run it again, all three repetitions, on a quiet host,
with A-B-A. If the statement timeouts occur again without load, examine them.~~ Closed
2026-11-29: the later full capacity runs of main (`main-2026-11-28-night.json` and
`main-2026-11-29.json`, RFC 0035) ran the three churn workloads with three repetitions at 1,
2 and 4 writers, without SQL errors or statement timeouts.

## Review

A high-effort review of the first plan (2026-11-23) found:

- step 4 gave the published event to an added group, and could visit a group twice;
- step 4 understated the open cases, and did not say that writers wait on the added locks;
- step 5 would recover nothing, because a consumer confirms at once;
- the stuck-work case would be released at registration;
- finding 3 gave the wrong reason;
- finding 4 did not take the skip scan into account;
- adoption could fail silently;
- step 6 duplicated the micro-benchmark stub and had no make variable.

Each is handled above. The review also proposed an idle poll for step 4, which the
developer rejected.
