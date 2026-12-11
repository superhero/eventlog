# RFC 0034: Event body limit

2026-11-23 · Developer and Claude Code · Outcome: built and tested

Item 8 of the open items, from RFC 0007: "a limit on the body size, which would also bound
the validation cost."

## Problem

- No limit applies to an event body except the PostgreSQL limits (255 MB for JSONB).
- Validation reads the whole body, with all errors (RFC 0007). A large invalid body costs
  much time.
- A failed append stores the body again in its failure record, and sends it over the
  dblink loopback (ADR B03).

## Decision

1. **Where.** The append and publish entry points call `event_body_check` first, before
   the validation. The system's own appends, such as "event queued", are not checked: their
   bodies do not come from a caller, and a low limit must not block them. A replay inserts
   the stored events directly, so it does not check them again (RFC 0036, BL2).
2. **Measure.** `event_body_size()`: the bytes of the JSONB form before compression. A body
   from a client is not compressed, so its size costs nothing to read. A body read from a
   table can be compressed, so it is expanded first (RFC 0036, BL3).
3. **Structure events.** "derived behavior" events are not limited, so a low limit cannot
   block the event that raises it again (RFC 0036, BL5). A limit of NULL rejects each
   body, so a wrong replacement does not turn the limit off.
4. **Default: 1 MiB.** Common limits for one message: SQS and Kinesis 1 MiB, Kafka about
   1 MB by default, EventBridge 256 KB. Large content goes elsewhere, with a reference in
   the event.
5. **Change it.** `event_body_limit()` returns the limit. A structure event that replaces
   the function changes it (ADR B04). So a replay applies each limit from its place in the
   stream. A setting would not work: a caller can change a setting for its session (ADR
   C02).
6. **Error.** SQLSTATE 54000 (`program_limit_exceeded`), with the size and the limit in the
   message.
7. **Failure record.** `failure_record_and_raise` leaves out a body over the limit, for any
   failure, so it is neither sent over the loopback nor stored (RFC 0036, BL1, BL4, BL6). If
   the size cannot be read, it leaves out the body too, so the original failure is still
   recorded and raised (ADR B03).

## Changes

| Where                                 | Change                                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `sql/3-functions.sql`                 | `event_body_limit()`, `event_body_size()`, `event_body_oversized()`                                |
| `sql/7-access-control-black-list.sql` | Revoke them and `event_body_check` from PUBLIC                                                     |
| `sql/5-procedure.sql`                 | `event_body_check`, called by the append entry point. The body rule in `failure_record_and_raise`. |
| `lineage/0026`                        | The publish entry point calls `event_body_check`                                                   |
| `tests/pgtap/body-limit.sql`          | 13 tests                                                                                           |
| `tests/event-contracts.feature`       | A rule with 6 scenarios                                                                            |

## Cost

The check reads the stored size, and expands only a compressed body. Measured on
2026-11-25 with `make bench-micro`: about 6 µs on each append (RFC 0036).
