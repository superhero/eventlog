# eventlog

Prototype of an event-sourced log on PostgreSQL with plv8. In development; the git
remote is github.com/superhero/eventlog (public). No deployed database.

## Documents

- `docs/canon/adr/`: decisions and why. Read the relevant ADRs before changing behavior.
- `docs/canon/sop/`: procedures for recurring tasks, such as adding an extension or a make
  target. Follow the relevant SOP, and update it when the procedure changes.
- `docs/canon/rfc/`: reviews and discussion behind decisions. Record review sessions here.
- `docs/canon/ubiquitous-language.md`: the terms of the model (ADR A13, SOP 0014).
- `docs/manual/`: the handbook, an A–Z walkthrough of the system, and the guides, one for
  each use case (RFC 0045).
- `docs/overview/`: an overview of the system.
- `docs/backlog/`: the open work, one file for each item, sorted by priority. The
  `docs/backlog/README.md` tells how to write, sort and remove the items.
- GitHub issues are an intake, not a second backlog. SOP 0018 tells how to handle them.
- Decided backlog work needs no issue and no new approval. SOP 0020 tells which items an agent
  does alone, and when it stops.
- How to write each type: SOP 0001. Keep all three short and direct.
- `.agents/` is git-ignored. It holds machine-local notes, and during development the
  benchmarks (`.agents/benchmarks/`), which will later feed the QA and test suite.

## Rules

- Write all text in Simplified Technical English (the STE skill), with American spelling:
  docs, comments, messages and commit messages. Names keep their spelling until a
  deliberate rename: identifiers, file names, stored aggregates and events. The skill is in
  `.agents/skills/simplified-technical-english/SKILL.md`. Also use it in replies to the
  developer. Keep the text short: less is more.
- Stay deployable on Amazon RDS: no custom engine builds, patches or compile-time changes, except
  our correction of plv8 (ADR A02).
- No migrations during development; change `sql/` and use a fresh database (ADR A03).
- Before committing, follow SOP 0005: format, lint, check, and the conventions it lists.
- Fix a confirmed, low-risk defect directly, with no backlog item (SOP 0005, "Defects").
- Commit each finished step of the work. Do not ask before you commit. Do not amend a
  commit that is pushed: make a new one.
- Push each commit immediately, on each branch (SOP 0022, "Push"). The repository is public: before
  the commit, make sure that it has no secret and no private data.
- Every new routine is revoked from PUBLIC unless deliberately exposed (ADR C01).
- Writer entry points must not be affected by the caller's session (ADR C02). Qualify
  `pg_catalog.*` and `contract_validator_functions` objects.
- Run everything through make targets (ADR A04, SOP 0007); `make help` lists them. Never
  run `npm`, `node`, `docker` or `docker compose` directly for project operations. If a
  target is missing, add one.
- Verify in rounds (SOP 0022): the tests of the changed parts on `feature/{foo}` or
  `patch/{foo}`, rebased on the latest `release/{version}`. After changing `sql/`, `lineage/`, `src/`,
  `build.js` or `qa/`, run `make check` on `qa/{foo}/lvl_1` before the merge into the release branch.
  Only a finished release goes into `main`. The open checks are in `docs/verification/`.
  Never run `make reset` for QA; it deletes local data.
- `tests/*.feature` have no harness yet. Never report them as passing. The feature files in
  `tests/sdk/`, `tests/config/` and `tests/make/make.feature` run in `make check` (RFC 0047,
  RFC 0059). The feature files in `tests/portal/`, `tests/chaos/` and `tests/make/targets.feature`
  run only on demand, with `make check-portal`, `make chaos`, `make check-make-deep` or
  `make check-deep`.
- Benchmark validity limits are provisional (SOP 0006). Never adjust them after a run to
  accept its result.
