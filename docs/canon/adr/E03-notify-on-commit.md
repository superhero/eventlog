# ADR E03: Consumers are notified when an event commits

Status: Accepted · 2026-11-10, revised 2026-11-29, 2026-12-07 (RFC 0051),
2026-12-25 (RFC 0056, question 7: decided by Claude Code, not reviewed by the developer)

## Context

Push delivery (ADR E02) needs a signal that reaches the consumer without polling.
Proving this model is a goal of the project.

## Decision

- An assigned consumer is notified once per event, when the event commits, and never for
  a rolled-back event.
- The notification says which groups it is for, and carries the event or enough to fetch
  it by identity.
- A consumer that another connection unregisters is notified when the unregistration
  commits. The payload is a JSON object, so the consumer can tell it apart from work
  (RFC 0051, SOP 0010).
- The channel of a consumer is `consumer_` and a random token. `LISTEN` needs no privilege, and
  a payload can have the event body, so the channel is a secret between the system and the
  connection. `connections_identify` gives a connection its own channel. No client role can
  read the channel of another connection.
- The log keeps the token, in the `connection registered` event, so a replay gives each
  connection the same channel (ADR B02). The reads for clients give the event without the
  token.

## Consequences

PostgreSQL serializes the commits of all notifying transactions.
Each new routine that returns the body of any event to a client must remove the token, with
`event_body_redacted`.
These can still find a channel:

- A session with the same login as the consumer, or with `pg_read_all_stats`. It can read the
  `LISTEN` statement in `pg_stat_activity`. Thus give each application its own login (ADR C01).
- A login with `deriver_log`: its structure events run with the rights of the log owner
  (ADR B04). A login with `indexer_log`: its index definitions also run as the log owner
  (RFC 0031).
- An administrator of the server, from `pg_stat_statements` or from a server log that records
  statements.
