# SOP 0016: Adding a setting

Serves: ADR A04, B01, B02, C04, D02

## Intent

Each value that an operator can change is a setting, with one place for its type, its range,
its description and its default (RFC 0058). A new setting then gets its variable, its question
in the wizard, its contract and its first event from the build, with no hand-written SQL.

## Steps

1. **Select the object** (RFC 0058, "Build settings and runtime settings"):
   - `build`, the default: the build writes the value into the definitions. A change needs a
     new database or `make upgrade`. No call reads it, so it costs nothing in a call.
   - `runtime`: only when a change at run time is worth its cost. An owner reads the value at an
     effective time.

   For a build setting, skip steps 2, 6 and 8. For a runtime setting, skip step 5.
2. **Select the kind** of a runtime setting. The kind tells how the value applies:
   - `CALL`: a routine reads it in each call;
   - `RUN`: a procedure reads it at the start of each run;
   - `SCHEDULE`: the projection reschedules a pg_cron job of the owner;
   - `SERVER`: `make images` writes it into the server parameters;
   - `DATABASE`: the setup writes it with `ALTER DATABASE SET`;
   - `PROCESS`: a program reads it when it starts. The database never holds it.
3. **Add the key to `config.schema.json`,** in its object. The key is `section.name`, in lower
   case, and unique in both objects. The object is not a part of the key, its variable or its
   event. Give the type, the range and a description in STE. The description is the question of
   the wizard. A build setting is an integer, a boolean or an enum of SOP 0017, and has no `x-`
   field. A secret is never a build setting. For a runtime setting, add `x-kind`, in upper case
   (SOP 0017). Add `x-job` for a `SCHEDULE` key, and `x-parameter` for a `SERVER` or `DATABASE`
   key. Add `x-secret` for a `PROCESS` key that holds a password or a token. Add
   `x-local-default` only for a `PROCESS` key that needs another default when the environment is
   named `local`, such as `pg.sslmode`. Give a unit in the name, for example `_ms` or
   `_seconds`. The range of a build setting must be safe with each routine and with each caller
   of the repository, for example the portal: a value that is not safe must fail in the build.
4. **Add the default to `config.default.json`,** in the same object. Use the value of the
   constant that the key replaces, so the behavior does not change.
5. **Write the placeholder of a build setting** in place of the constant, in a file of
   `lineage/`:
   - `build_setting ('<key>')`: the value;
   - `build_setting_seconds ('<key>')`: the value of a key in `_ms`, in seconds;
   - `runtime_setting_keys ()`: the keys that the database holds. Only the entry point of the
     settings uses it.

   `build.js` replaces it with a literal (`src/config/render.js`). In a `RAISE`, give the value
   as an argument of `%`. Do not write the value in a comment, because it can change. Compare
   the definitions at the defaults with the definitions before the change. A write path must get
   no new work.

   **A key that moves from `runtime` to `build`** keeps its name. Remove each read with
   `system_setting_value` in the same change. `make upgrade` finds such a read in the database,
   and stops when the stored value is different from the build. A new runtime setting needs a
   contract, so `make upgrade` stops until RFC 0030 has a step for it.
6. **Read a runtime setting.** For `CALL` and `RUN`, replace the constant in the routine with
   `system_setting_value ('<key>')`, cast to its type. Read it once in a run, not in each
   round. A SQL function checks its body when the lineage creates it, so a routine that
   comes before the settings in the lineage must be PL/pgSQL. A projection never reads a
   setting, because a replay can run after a later change of it. The append reads the
   setting and writes the value into the event body, and the projection reads the body (ADR
   B02). For `PROCESS`, read it with `loadSettings` of `src/config/settings.js`.
7. **Run `make lint`.** It finds a key without a default, a default without a key, a routine
   that reads a key that the database does not hold, a build setting that no lineage file reads,
   and a placeholder that the build cannot replace.
8. **Measure a runtime key on a write path.** For a `CALL` key on the append or the
   publication, run the step `setting-read` of the benchmark plan of RFC 0058 (SOP 0006)
   before you keep the read. RFC 0058 measured it on 2026-12-11: a table lookup costs about
   2 % of one append.
9. **Update the tests.** A test that checks the constant now checks the setting. Add a
   scenario to `tests/system-settings.feature` if the key applies in a new way. For a build
   setting, add its files to the counts of `qa/settings.test.js`, and add a scenario to
   `tests/config/build.feature` that shows the effect of another value.
10. **Prepare the change** (SOP 0005).
