# RFC 0026: Closed connections

2026-11-23 · Developer and Claude Code · Outcome: implemented, with design B

Follows RFC 0024. A consumer is a connection (ADR B05). When the connection closes without
an unregister, the consumer stays online in the table: it can be picked for new work, and
its unconfirmed work stays with it. The developer chose an event-driven fix, not a
scheduled job.

## Plan

Revised after a high-effort review of the first plan (see Review below).

### 1. When the check runs

All assignment goes through `consumer_queues_assign_waiting` (lineage 0047). A publication,
a registration, a confirmation and an unregister call it for their groups. At the start of
each group, a new step `consumer_queues_release_closed` runs:

1. Take the group lock. A publication takes it only later, in the consumer selection.
2. Clear the statistics snapshot (`pg_stat_clear_snapshot()`). PostgreSQL keeps one snapshot
   of all connections for the whole transaction, so an old one could miss a consumer that
   connected after it, and close a live consumer.
3. Find the consumers of the group that are online in the table, but whose connection
   (process ID and start time) is not in `pg_stat_activity`.
4. Record each one as closed (2), in connection ID order.
5. Release the unconfirmed work in the group of every closed consumer (4).
6. Exclude the closed consumers from this assignment, also those that another transaction
   is recording.

So a registration checks the other consumers of its group, and every assignment checks the
busy consumers and the free ones.

### 2. The event: "connection closed"

- Subject `connections`, body `{"connection_id": "..."}`. A consumer ID is the connection ID
  and is unique across groups, so the event is appended once for each connection, not once
  for each group (developer).
- Appended by the connection whose call found it. The append entry point already rejects
  the `connections` subject from clients.
- Before the append, the check takes a transaction advisory lock for that connection with
  `pg_try_advisory_xact_lock`, then reads `connections_closed` again. If another transaction
  holds the lock, it is recording the same closure: the check skips the append and never
  waits. So two checks in different groups cannot fail on the primary key or deadlock.

### 3. The projection: `connections_closed`

- One row for each closed connection: `connection_id` is its primary key and references
  `connections`, with the closing time. A second "connection closed" for one connection
  fails (developer).
- It also sets `consumer_offline` on the consumer's rows in every group that are still
  online (`WHERE consumer_offline IS NULL`), so an earlier unregister time stays.

### 4. Releasing the work

The check holds only the locks of the groups being assigned, so it releases work only in
those groups: every unconfirmed row whose consumer is closed, also when a check in another
group recorded the closure. Work in another group is released at that group's next
assignment. A group without events keeps its stuck work until its next event: that is the
limit of an event-driven check.

### 5. The live check, alternatives to measure

|     | Alternative                  | How                                                                       |
| --- | ---------------------------- | ------------------------------------------------------------------------- |
| A   | One lookup for each consumer | `pg_stat_get_activity(pid)` for each online consumer of the group         |
| B   | One scan for each group      | `pg_stat_get_activity(NULL)` once, joined to the group's online consumers |
| 0   | No check                     | Today's assignment, as the reference for the overall cost                 |

An advisory lock for each connection was rejected in RFC 0024: any connection can take any
key. `make bench-micro` alternates the designs (ADR A09):

- Isolated: the whole step (snapshot clear, live check and release query), for a group of
  1, 4 and 8 online consumers.
- Overall: a publication to that group and its confirmation, with A, B and 0.
- Both at `max_connections` 100 and 1000, because the snapshot copies every backend slot.

### 6. Tests

pgTAP, with stand-in connections: a closed one has a process ID that is not running, an
open one points at a server process. The test server has eight server processes.

1. A publication finds a closed free consumer: "connection closed" is appended, the
   consumer is offline in all its groups, and the event goes to an open consumer.
2. A publication finds a closed consumer with unconfirmed work: the work is released and
   assigned to an open consumer. Confirmed work stays.
3. A registration, a confirmation and an unregister each find a closed consumer.
4. A consumer in two groups: one "connection closed", offline in both groups. Its work in
   the other group is released at that group's next assignment.
5. A consumer that unregistered from one group keeps that offline time.
6. A second "connection closed" for one connection is rejected by the primary key.
7. Open consumers are not touched.

A JavaScript probe, with real connections:

8. A consumer that connects and registers after the checking transaction read the
   statistics is not closed.
9. Two transactions in different groups find the same closed connection at once: one
   records it, the other skips it, and both calls succeed.
10. A real connection that closes is found and closed by the next publication.

The replay-order check gets a rule: "connection closed" comes after the connection's
"connection registered". The release rule also accepts a "connection closed" for the
consumer before the release, as an alternative to "consumer unregistered".

### 7. Changes to tests that exist

Stand-in consumers whose process ID is not running would now be closed. Stand-ins that must
stay online point at server processes, in the pgTAP files and in `qa/stand-in.js`.

### 8. Documents

ADR B05 is revised: a closed connection is detected and its work released. SOP 0010 and the
feature files are updated.

### 9. Not in this step

- The capacity benchmark registers more stand-in consumers than there are server
  processes, so the check closes them. Its consumers must register on their own
  connections. Done in RFC 0027, which also releases the work in the closed consumer's
  other groups.
- A consumer whose connection is open but does not respond is not detected.

## Results

`make bench-micro`, 40 rounds after 5 warm-up rounds, 2026-11-23, host load 2.4 to 4.7.
Medians in µs for one check of a group with open consumers. Three runs: max_connections
100, 1000, and 100 again after the switch to B.

| Consumers | A                  | B                  | B / A (median of rounds) |
| --------- | ------------------ | ------------------ | ------------------------ |
| 1         | 19.4 · 22.3 · 18.8 | 24.0 · 28.1 · 23.9 | 1.25 · 1.26 · 1.24       |
| 4         | 26.0 · 28.0 · 23.6 | 26.1 · 28.5 · 24.2 | 1.00 · 1.02 · 1.04       |
| 8         | 33.8 · 37.0 · 31.8 | 28.4 · 30.5 · 26.7 | 0.81 · 0.83 · 0.84       |

- A grows about 2.1 µs for each consumer, B about 0.6 µs. B is cheaper from about four
  consumers, and costs 5 µs more for one. B was chosen, because its cost stays flat as a
  group grows.
- max_connections 1000 adds 2 to 4 µs to both designs.
- Overall, a publication with its confirmation runs two checks. Its times were bimodal
  (about 400 µs or 1,300 µs for each batch), and the ratios between rounds spread from 0.3
  to 4.9. So the overall run does not show the cost. The isolated step gives about 50 to
  60 µs for each publication and confirmation.
- A first run kept all rounds in one transaction and gave about 1 ms for each check. Each
  confirmation leaves a dead entry in the index of unconfirmed work, and that transaction
  could not skip them. Each batch now runs in its own transaction, as in production.

Reports: `.agents/benchmarks/micro/closed-connections-*.json`.

## Review

A high-effort review of the first plan (2026-11-23) found: the cached statistics snapshot
(1.2), the missing group lock on a publication (1.1), a primary-key failure and a deadlock
when two groups close one connection (2), an overwritten unregister time (3), tests that
cannot find these (6), no replay rule (6), a benchmark that hides the growth with
`max_connections` (5), and ADR B05 left stale (8). Each is handled above.
