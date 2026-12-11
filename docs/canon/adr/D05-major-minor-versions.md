# ADR D05: Contract versions are major.minor

Status: Accepted · 2026-11-25, allocation from the log 2026-11-29

## Context

A subscriber must be able to receive the later versions of a contract that it can still
read, and no others (RFC 0039). A plain version number tells nothing about compatibility.

## Decision

- A version is `major.minor`. The first version is `1.0`. There is no patch number.
- A change is minor if each event that is valid in the new version is also valid in the
  old version. Otherwise, it is major.
- The registration states the change. The system allocates the number: a major change
  gets the next unused major number, and a minor change the next unused minor number of
  the highest registered major version. A removed version is never used again.
- The allocated versions are read from the log: each contract event has the root
  `aggregate.event.version`, and a removal does not remove the registration (RFC 0044).
  Major and minor compare as integers.
- A removal must name a registered contract, so each root in the log names a real contract.
- A registration needs READ COMMITTED. An older snapshot would not see a later registration
  and removal, so it could give out a removed version again (SQLSTATE 25000).
- Registration trusts the stated change. It does not compare the schemas.

## Consequences

A subscription can select `2.*` and get each 2.x version. A wrong "minor" sends events that
old consumers cannot read. A check of the rule can come later, for Avro first.
