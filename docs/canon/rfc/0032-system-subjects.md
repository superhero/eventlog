# RFC 0032: System subjects

2026-11-23 · Developer and Claude Code · Outcome: built and tested

Item 6 of the open items, from RFC 0020: writers can register contracts of system subjects.

## Findings

The system subjects are "event schemas", "consumer coordination", "derived behavior" and
"connections" (`event_subject_is_system`).

1. A client can remove a system contract that no event uses yet, such as "connection
   closed". Then the system's own append fails, so each assignment fails.
2. A client can register a new version of a system contract. The system appends version 1,
   so this has no effect.
3. A publisher can publish each system event except "derived behavior". The publish entry
   point does not have the checks of the append entry point.

## Developer

- The users are trusted. A user who writes such an event does it because it is necessary,
  for example to resolve a problem. This is a flexibility of the system, not a defect.
- A stricter rule is optional. It is a wrapper around the entry point that adds the check.
  The implementation then decides who gets which entry point, through the roles (ADR C04).

A first fix added the checks to both entry points. It was removed, then restored by the
decision below.

## Decision (developer, 2026-11-23)

The entry points already reject the system events that the system must append itself. Keep
that model, and do not change it now. So the three findings are fixed in the same way:

- The publish entry point rejects each system subject with SQLSTATE 42501. A system event
  goes only through the append entry point, with its checks.
- The append entry point rejects "schema registered" and "schema removed" for a system
  subject with SQLSTATE 42501. It normalizes the subject in the body first.
- The system contracts come only from the setup (`sql/9-init.sql`). During development, a
  new system contract changes that file, and needs a fresh database (ADR A03).

An event whose subject is not normalized matches no contract, so the append rejects it.
So another spelling of a system subject does not pass the checks.

Later, if the trusted model is wanted: open entry points for the users that resolve
problems, and the checks in restricted wrappers, each with its own role.

## Changes

| Where                               | Change                                                                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sql/5-procedure.sql`               | The append entry point rejects contract events of system subjects.                                                                                        |
| `lineage/0026`                      | The publish entry point rejects each system subject. The rules stay inline in each entry point, so a write does not call another routine (RFC 0036, SC7). |
| SOP 0003, SOP 0009                  | The rejections.                                                                                                                                           |
| `tests/pgtap/system-aggregates.sql` | 12 tests, as a writer and a publisher, with the failure record.                                                                                           |
| `tests/access-control.feature`      | Scenarios for both entry points.                                                                                                                          |

## Open

- Closed for now (developer, 2026-11-28). The checks are in the entry points only. A
  structure event runs as the owner, so its definition can still delete a system contract.
  The users who append structure events are trusted, and can do this to resolve a problem.
  If it becomes necessary, reopen it: a guard in `event_schemas_append_only` would reject
  each delete of a system subject, with `event_subject_is_system`.
