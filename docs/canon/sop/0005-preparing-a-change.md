# SOP 0005: Preparing a change for commit

Serves: ADR A04, A10, F01, F02

## Intent

Every commit passes the same checks as CI, follows the house style, and carries the
document updates that explain it.

## Steps

1. **Format:** `make format`.
2. **Check fast:** `make lint`, and fix every finding. Never use a fixer to silence a rule.
3. **Check fully:** `make check` after any change to `sql/`, `lineage/`, `src/`, `build.js` or `qa/`.
   Never reset the development database to make it pass. For a deeper analysis, for example after
   a change to `src/portal/`, the closure, the recovery modes or the connection watcher, also run
   `make check-deep`.
4. **Update the feature files** if behavior changed, and run their coverage check
   (SOP 0013).
5. **Update the documents** in the same change: an SOP if a procedure changed, an ADR if
   a decision changed, an RFC for the discussion behind it, and `make help` if a target
   changed.
6. **Commit** with a conventional message, `type(scope): summary`, adding `!` and a
   `BREAKING CHANGE:` line when an interface changes. When the change is for a GitHub
   issue, add the line `Refs #N` to the body, so GitHub shows the commit on the issue. Do
   not use `Closes #N` (SOP 0018).

## Conventions the checks enforce

- SQL keywords in uppercase; identifiers unchanged.
- Allman layout for structural SQL parentheses (table definitions, CTEs, query wrappers)
  and JavaScript code blocks. Short calls, casts, key lists and object literals stay
  inline.
- CREATE TABLE entries in this order: columns, constraints, foreign keys, primary key.
  Named constraints and keys are separate entries; no inline PRIMARY KEY or REFERENCES.
- CREATE INDEX statements directly after their table, never duplicating a key's index.
- One name per concept (ADR F01): event identity is `event_id`, `aggregate`,
  `root`, `event`, `version`. Entry points take them in the order aggregate,
  root, event, version, body (RFC 0044). A column that holds a PostgreSQL value is named
  `pg_` plus PostgreSQL's name for that value, for example `pg_session_user` and
  `pg_returned_sqlstate`. External keywords (JSON Schema, PostgreSQL) are never renamed.
