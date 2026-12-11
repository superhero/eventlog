# ADR B04: The system's structure is built from events

Status: Accepted, implemented · 2026-11-11, revised 2026-11-28 and 2026-12-02 (log owner, RFC 0049)

## Context

ADR B01 makes the log the source of truth for state. The tables and triggers that
project that state were created by initialization scripts, outside the log. The first
contracts could not be validated, because the validation they need did not exist yet.

## Decision

- Projection tables, triggers, routines and validation are added by events, in the order
  they must take effect.
- The first setup of a database is a small kernel plus a sequence of appended events. The
  kernel holds only:
  - what must exist before the first event can be stored and projected;
  - what the events must not build. A structure event runs its definition with the rights
    of the log owner, so the log owner must not have the privilege to create extensions or
    roles. Otherwise a deriver could get that privilege through an event (ADR C04);
  - what belongs to the cluster, not to the database. A role is shared by all databases
    of the cluster, and the replay check builds a second database in the same cluster
    (RFC 0037).

  The kernel never depends on objects that events create. The append entry point is an
  event too: the setup inserts its events directly (RFC 0037).
- Each structure event names one object. If its definition does not create or drop
  exactly that object, the append fails.
- Routines that structure events create are private, unless the event grants them to a
  role. Replacing a routine keeps its earlier grants.
- Only a dedicated role appends structure events, because they run with the rights of
  the log owner (ADR C04).
- A structure event always runs as the log owner, also in a replay, because its trigger
  is SECURITY DEFINER. Its definition cannot change the role (RFC 0049).
- A change to the structure is a new event, not a migration.
- Replaying the structure and contract events into a kernel-only database gives the same
  structure and contracts. QA checks this.

## Consequences

Replaying the log from the start rebuilds the structure as well as the state. A
statement that cannot run inside a transaction cannot be a structure event. An index on a
populated table is built after the commit, by the index builder (RFC 0031). Open
questions and the implementation steps are in RFC 0020 and RFC 0037.

The setup administrator runs only the part of the kernel that needs more privilege than
the log owner has: the roles, the extensions, the schemas of the validators and of the
partitions, the function that returns the start time of each connection, and the database
settings. On RDS, that
is the main user. The log owner, `owner_log`, runs the rest of the kernel and the lineage,
and owns each other object. It has no rights outside this database, and it reads the
connections of other logins only through that function. No client logs in as it
(RFC 0049).

A structure event can create a trigger, a row security policy or a function in `public`
that runs with the rights of the role that connects. So after the setup, the setup
administrator does not connect to the event database. It still creates logins and grants
roles, but these belong to the cluster, so it does them from another database. Only QA
connects as the setup administrator, to test databases. QA replays the log in a session
of the log owner.
