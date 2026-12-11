# ADR A01: Decisions, procedures and discussion are kept apart

Status: Accepted · 2026-11-10

## Context

Decisions, implementation notes and review discussion were mixed in agent notes and
AGENTS.md. The reason behind a choice was hard to find, and descriptions drifted from
the code.

## Decision

- An ADR (`docs/canon/adr`) states a decision and why: its goal and meaning, not how it is built.
- An SOP (`docs/canon/sop`) is a procedure for a recurring task on the project's artifacts, and
  refers to the ADRs it serves. It does not describe the implementation; the code does.
- An RFC (`docs/canon/rfc`) records review, proposals and discussion that lead to decisions.
- All three stay short and direct.
- ADRs are grouped by topic. A changed decision is edited in its ADR; git keeps the
  history.

- The three types and the ubiquitous language (ADR A13) are the canon, in `docs/canon`.
  The manual (`docs/manual`) and the overview (`docs/overview`) explain the system to its
  readers. They do not refer to the canon (RFC 0045).

## Consequences

AGENTS.md holds only working rules for agents and points to these documents.
