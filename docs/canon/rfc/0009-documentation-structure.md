# RFC 0009: Documentation structure

2026-11-09 to 2026-11-10 · Developer and Claude Code · Outcome: ADR A01, A03, SOP 0001

- **Finding:** AGENTS.md restated behavior line by line. `migrations/README.md` was a rename
  log for a database never deployed. Decisions were buried in Codex run and task notes
  under `.agents/`.
- **Developer:**
  - Trim AGENTS.md; how to run things belongs in the Makefile.
  - No migrations during development.
  - Remove the run, task and todo notes but keep their decisions.
  - ADRs state the goal and meaning only; implementation goes in SOPs; reviews become RFCs.
    All stay short.
  - ADR IDs: a topic letter plus two digits. Changes edit the ADR, and git keeps the
    history.
- **Considered:** renumbering ADRs by reading order; amendment files (`A01-01`). Both
  dropped as unnecessary.
- **Outcome:** ADR A01, A03 and SOP 0001. `.agents/` keeps machine-local notes, and the
  benchmarks during development; they will later feed the QA and test suite. The
  `AGENTS.override.md` symlink was removed.
