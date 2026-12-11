# ADR A04: The Makefile is the project's interface

Status: Accepted · 2026-11-10

## Context

Build, QA, formatting and database commands were spread across the Makefile, package.json
scripts and direct calls in CI, and the documentation mixed them.

## Decision

- Every operation is run through the Makefile, by people, agents and CI alike.
- package.json only defines the Node.js commands that the Makefile exposes. It holds no
  composition and no commands for other tools.
- Target names follow GNU and BSD Makefile conventions. The project extends them where an
  operation has no conventional name, such as running the database.
- Where the conventions use different names for the same operation, both are provided as
  aliases.
- A script in the root is permitted only if it runs one make target and has no logic of its
  own: it changes its arguments to make variables. `./config` runs `make config` and
  `make config-init` (RFC 0058).

## Consequences

- Documentation refers to make targets only.
- `make help` is the project's manual: it explains what each target does, when to use it
  and why, with use cases that walk through common tasks. Keeping it accurate is part of
  every change to the interface.
