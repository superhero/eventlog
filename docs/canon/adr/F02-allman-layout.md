# ADR F02: Code uses Allman layout

Status: Accepted · 2026-11-18

## Context

The developer finds Allman layout much easier to read.

## Decision

- SQL and JavaScript use Allman layout for structural blocks.
- Formatting is automated, one formatter per language, and never changes behavior.

## Consequences

PL/pgSQL bodies are laid out by the project's own block pass, with pgFormatter for each SQL
statement (RFC 0011).
