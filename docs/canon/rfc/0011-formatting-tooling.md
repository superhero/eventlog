# RFC 0011: Formatting tooling

2026-11-09 · Developer and Claude Code · Outcome: ADR F02

- **Finding:** about 2,500 lines of custom QA tooling, yet the output is inconsistent: lost
  CTE indentation, ELSIF chains stepping right, misaligned `END IF;`.
- **Proposal:** drop the custom Allman rule and use pgFormatter's standard layout.
- **Developer:** Allman reads much better. Keep it and fix the tooling; drop it only if that
  fails.
- **Outcome:** ADR F02. Fixed on 2026-11-18.
- **Cause:** pgFormatter formats a PL/pgSQL body as one text and loses track of its blocks.
  Defects: statements after `RAISE ... USING` one level too deep, SQL clauses at column 0
  inside blocks, `LOOP` attached to the last clause of a `FOR` query, `EXIT WHEN` split,
  `ROWS FROM (` read as a FROM clause, `ELSIF` chains stepping right.
- **Fix:** `qa/plpgsql-layout.js` finds the blocks itself and indents each part by its
  depth. Each SQL statement, and each part with a subquery, goes to pgFormatter on its own.
  Other statements keep their line breaks, with continuation lines one level deeper.
  pgFormatter still decides keyword casing. `ROWS FROM (` is masked for pgFormatter. A `FOR`
  query is laid out between `FOR ... IN` and `LOOP`, each on its own line.
- **DO blocks** (2026-11-18): a `DO` block is PL/pgSQL unless it names another language,
  so the layout, the Allman check, the token check and the keyword-case lint cover it too.
  A variable named `routine` became a keyword, so it is renamed to `definer`.
- **Tests:** a self-test fixture covers each construct and checks idempotence. The token
  check still rejects any output that changes the code. All files were reformatted once.
- **Test speed (2026-11-18):** `make check` takes about 50 s. The format check takes 18 s,
  because `qa/pgformat.py` starts Perl and loads pgFormatter for each input. Done:
  - The embedded queries and the PL/pgSQL statements share one pgFormatter run.
  - The formatter self-tests share one format run. Self-tests: 9 s to 6 s.
  - `node --check` is removed: the format check already parses every JavaScript file, and
    a self-test proves that it rejects a syntax error. No measurable time change.
  - pgFormatter loads once for all inputs of a run: `qa/pgformat-allman.pl --batch` calls
    the command line's own `beautify` for each input, so options and defaults stay the
    same. Format check: 18 s to 5 s, with the same output for every file.
