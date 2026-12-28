# ADR B05: Each event references the connection that appended it

Status: Accepted · 2026-11-20 · Revised 2026-11-23 (RFC 0026, RFC 0027), 2026-11-29 (RFC 0035,
RFC 0041), 2026-12-07 (RFC 0051), 2026-12-08 (RFC 0057), 2026-12-25 (RFC 0056)

## Context

Ownership used the login. Replicas of one service share a login, so one replica could
confirm, unregister or take over the consumers of another. A login also says nothing about
whether its client is still connected (RFC 0024).

## Decision

- The first append from a connection records it with a "connection registered" event,
  aggregate `system connection`. A client can make that first append with
  `connections_identify()`, which returns the connection ID and the notification channel. The ID
  is cached for the session once its registration is committed, because a rollback removes a
  registration that is not.
  The body holds the process ID and the start time of the connection. The server sets both,
  and the pair is never used again, so a client cannot fake it. The body also holds the random
  token of the notification channel (ADR E03).
- The ID of that event is the connection ID. Every later event references it in
  `log.connection_id`, with a foreign key to the `connections` projection.
- A trigger fills the column, so no client chooses it. The "connection registered" event gets
  an ID before the event that needed it, so a replay in ID order keeps the reference
  (ADR B02).
- A consumer is a connection in a group: the consumer ID is the connection ID. A client
  learns it from `connections_identify()`. Only that connection can register or report
  progress for the consumer. A new connection is a new consumer.
- An administrator can also unregister another consumer, with
  `consumers_unregister_other_with_retry`, and any connection can handle a dead letter
  (RFC 0051). The developer accepted that each login with `writer_log` or `publisher_log`
  can do this. The events reference the connection that appended them, and `connections`
  records its login, so the log shows who did it.
- Whether a connection is still open is live state. Each assignment reads it for the
  consumers of its group. A closed connection is then recorded with a "connection closed"
  event, once for each connection, so a replay never reads live state (RFC 0026).

## Consequences

- A consumer uses one connection to listen, register, confirm, finalize and unregister.
  A pooler that shares connections between clients does not work for consumers.
- The `connections` table and the column are in the kernel. A structure event runs inside
  a trigger on the event table, and PostgreSQL does not let it alter that table.
- Each append identifies its connection. With the session cache, this costs about 4 µs,
  against about 90 µs for a lookup (RFC 0024).
- A consumer whose connection closes without unregistering is offline in all its groups
  from the next assignment in one of them. That assignment also releases its unconfirmed
  work in its other groups, unless another transaction holds a group's lock: that group
  releases it at its own next assignment. The connection watcher, a system job, finds a
  consumer of a group without new events within one interval of its job (RFC 0057, "Watcher:
  the interval").
- A system job is a connection too. Its connection is recorded at its first append, so a
  job that appends nothing records nothing. The connection watcher and the job for due work
  (ADR E04) each start a run about each minute, with a new connection, and loop in it. The
  connection watcher does a round each short interval, so an idle round must append nothing
  (RFC 0057). A run keeps one connection, so it appends at most one "connection registered"
  (RFC 0035).
- Private routines can append for a given connection. Only the log owner can call them, and
  the public entry points pass the caller's own connection. Tests use them for stand-in
  connections.
- Nothing runs at login. A login event trigger was tried and dropped: it would fail each
  login on a read replica, which cannot write. It also ran for the loopback login of the
  failure recorder, which RFC 0041 later removed (RFC 0024).
