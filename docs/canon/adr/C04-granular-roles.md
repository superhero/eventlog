# ADR C04: Permission roles are granular building blocks

Status: Accepted · 2026-11-11, revised 2026-12-02 (RFC 0049)

## Context

Applications and people need different combinations of access. A writer does not always
need to read, and a reader must not be able to write.

## Decision

- Each permission role grants one capability, such as appending, publishing or reading.
- Permission roles are never granted to each other.
- Each login role is granted exactly the permission roles that its user needs.
- The log owner, `owner_log`, is not a permission role. It is never granted to a login or
  to a permission role, because a structure event runs with its rights (ADR B04). The one
  exception is the setup administrator, a member with SET and without INHERIT. The setup
  stops if a setup administrator that is not a superuser inherits it (RFC 0049).

## Consequences

A new capability is a new permission role. Granting access is a choice for each user,
never a side effect of another role.
