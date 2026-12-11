# ADR C03: Commands change state, functions compute

Status: Accepted · 2026-11-08

## Context

Routines that changed state but returned unused values hid their intent.

## Decision

- Operations that change or initialize state are commands (procedures).
- Functions only compute values, or exist where PostgreSQL requires them (triggers,
  callable validators).
- No layers that only forward a call.

## Consequences

Callers invoke commands explicitly and receive results through output parameters.
