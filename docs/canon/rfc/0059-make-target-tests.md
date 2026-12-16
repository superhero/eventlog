# RFC 0059: Tests of the make targets and the config commands

2026-12-09 · Developer and Claude Code · Outcome: built; layer 1 passes, and since
2026-12-11 layer 2 passes 4 of 4 scenarios (see "Server crash in the validation step");
`make check-deep` passes on main (2026-12-16)

## Proposal

The developer asks for tests of all make targets and their variables, and of the config
commands of RFC 0058. Now no test examines the `Makefile`. A wrong variable name or a
removed target shows only when a person runs it.

## Now

- The `Makefile` has 33 targets, with `help`, and 11 aliases (`build`, `test`, `fmt`, `benchmark`, and
  others). `make help` describes them.
- The targets take 18 variables, for example `ONLY`, `PROFILE`, `OUTPUT`, `STEP`, `SIZES`,
  `SEED`, `EVENTS`, `KILLS`, `VARIANT`, `PLANS_ONLY`, `MAX_CONNECTIONS`, `BASELINE`.
- `make check` runs most targets of QA, so a failure there shows. The other targets are not
  tested: `up`, `down`, `reset`, `psql`, `logs`, `portal-up`, `portal-image`, the `bench`
  targets, `bench-clean`, `clean`, `distclean`, `depend-update`, `depend-audit`.
- The config commands of RFC 0058 (`apply`, `init`, `get`, `env`, and the `./config`
  script) are on the branch of RFC 0058. Only the loader under them has unit tests.

## Design

Two layers. The first layer is fast and part of `make check`. The second layer starts
containers, so it runs only on demand.

### Layer 1: the plan of each target (`make -n`)

`make -n <target>` prints the commands of a target and its prerequisites, and runs none of
them. A test runs it for each target and each variable, and examines the output. It needs no
Docker and no database, and the full set runs in a few seconds.

| Check                                                                                  | Example                                                                     |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Each target in `.PHONY` has a rule, and each rule is in `.PHONY`.                      | `check-deep` is in both.                                                    |
| Each target and alias has an entry in `make help`, and each entry names a target.      | `make bench-clean` is in the help.                                          |
| An alias runs the same commands as its target.                                         | `make -n test` equals `make -n check`.                                      |
| Each variable reaches its command, with the correct flag.                              | `ONLY=pacer` gives `--only pacer` to `qa:integration` and to `qa:capacity`. |
| A target without its variable passes no empty flag.                                    | `make -n bench` has no `--only`.                                            |
| The prerequisites come in the correct order.                                           | `check-integration` builds with `qa-build` first.                           |
| No recipe calls `npm`, `node` or `docker` outside make in a way that SOP 0007 forbids. | A recipe line that starts with `node` is a finding.                         |

Limits of this layer:

- `make -n` still runs a line that starts with `+` or that uses `$(MAKE)`, and each
  `$(shell ...)`. The test refuses a new line of these types, so the dry run stays safe.
- It does not prove that a command works. It proves that make sends the correct command.

### Layer 2: the targets that touch a running system (on demand)

These targets start containers or change files: `up`, `down`, `psql`, `logs`, `reset`,
`portal-up`, `bench-clean`, and the `bench` targets with their smallest size.

- **Safety.** A test never touches the development database. Each test runs with its own
  Docker Compose project name and its own volume, and removes them at the end. `reset` runs
  only in that project.
- **Speed.** The `bench` targets run with the smallest profile or one short step, for example
  `make bench PROFILE=smoke` and `make bench-micro STEP=watcher-idle`. The test checks that
  a report is written, not the numbers.
- **When.** This layer is part of `make check-deep`, not `make check`. It needs a quiet
  machine, as each benchmark does.

### Config commands (on the branch of RFC 0058)

These tests need the code of RFC 0058, so they are written on its branch:

| Command                                  | Test                                                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `./config`                               | Each argument becomes the correct make variable: `./config --env=qa` runs `make config ENV=qa`, and `./config init --env=qa` runs `make config-init ENV=qa`. Layer 1, with `make -n`. |
| `make config`, `make config-init`, `ENV` | The plan of each target, with and without `ENV`. Layer 1.                                                                                                                             |
| `get <key>`                              | Prints the value from the correct source. An unknown key is an error.                                                                                                                 |
| `env`                                    | Prints one `export` line for each process key, with correct shell quotes, also for a value with a quote.                                                                              |
| `init` (the wizard)                      | Answers through stdin: an empty answer takes the variable, then the default. An incorrect value is asked again. A secret is not echoed. The file `config.{env}.json` has the answers. |
| `apply`                                  | On a temporary database: a changed value appends one event, the same values append none, a removed key gets its default again, and a login without `writer_setting` is refused.       |

### Where the tests are

- `tests/make/make.feature` holds the scenarios, as SOP 0013 needs. Vitest with quickpickle
  runs them, as for `tests/sdk/`. Steps in `tests/make/make.steps.ts`.
- `tests/config/config.feature` holds the scenarios of the config commands (branch of RFC
  0058).
- New target `check-make`. It is part of `make check`, because layer 1 needs no Docker.

## Decisions (Claude Code, 2026-12-09)

The developer left these details to Claude Code.

1. Layer 2 is part of `make check-deep`. It needs a quiet machine, as the other deep suites do.
2. Layer 2 does not run `depend-update` or `depend-audit`, because they read from the network,
   and `depend-update` changes `package-lock.json`. Layer 1 covers their plan.
3. Feature files with Vitest and quickpickle, as for `tests/sdk/`, because the feature files
   are the specification (ADR A05).

## Built (2026-12-09)

Written on the branch `make-target-tests`. The first runs are in "Review round 6".

| Part    | Where                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------- |
| Layer 1 | `tests/make/make.feature`, `make.steps.ts`, `makefile.ts`, target `check-make` in `make check`  |
| Layer 2 | `tests/make/targets.feature`, `targets.steps.ts`, target `check-make-deep` in `make check-deep` |

Changes to the targets, so that a test can use its own database:

- `EVENTLOG_PG_PORT` gives the host port in `compose.yaml` and the port of `make portal-up`.
  Since the merge with RFC 0058, make sets it for Docker Compose from the config (`pg.port`,
  default `5432`), and the portal reads `pg.port` with the loader. In both, the variable wins
  over the config file. The test sets another port and
  `COMPOSE_PROJECT_NAME`, which Docker Compose reads itself.
- `BENCH_VOLUMES` (default `eventlog-bench-`) gives the prefix of the volumes that
  `make bench-clean` deletes. An empty value stops make, and a name that does not start with
  the prefix stays. The test uses a prefix of its own, so it never deletes a kept
  benchmark database.
- `make psql` adds `-T` to `docker compose exec` when stdin is not a terminal. Thus SQL on
  stdin works, for the test and for a person.

Layer 1 tests that the defaults did not change. Layer 2 runs `make bench PROFILE=smoke`, which
keeps its seed volume as a normal run does.

## Decision

Accepted. Layers 1 and 2 are built on the branch `make-target-tests`, and the config tests on
the branch of RFC 0058.

## Review round 1 (2026-12-09)

A review at high effort found 7 defects. All are fixed. Nothing has run yet.

| #   | Finding                                                                                                     | Fix                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | The alias step ran `make -n bench-compare`, which stops without its reports, so `make check` always failed. | The step skips a target with no alias (`tests/make/make.steps.ts`).                                      |
| 2   | `Given` and `When` defined the same step text, which quickpickle reports as ambiguous.                      | One definition (`tests/make/targets.steps.ts`).                                                          |
| 3   | After a failed `make portal-up`, the kill threw, and the Docker cleanup did not run.                        | The kill is in `try`, and the cleanup is in `finally`.                                                   |
| 4   | The portal scenario passed with no database, because the page needs none.                                   | A sign-in with a wrong password must give 401. A database that the portal cannot reach gives 503.        |
| 5   | A target that hangs stopped the suite forever, because `spawnSync` blocks the step timeout.                 | `spawnSync` has a timeout of 900 s and `SIGKILL`.                                                        |
| 6   | An empty `BENCH_VOLUMES` matched each volume, and the filter matched any part of a name.                    | An empty value stops make. A `case` keeps only the names that start with the prefix. Layer 1 tests both. |
| 7   | `DB_PORT` is a common name, so a variable of another project moved the database of `make up`.               | The name is now `EVENTLOG_PG_PORT`, the name of the port setting on the branch of RFC 0058.              |

## Review round 2 (2026-12-09)

A second review found 4 defects. All are fixed. Nothing has run yet.

| #   | Finding                                                                                                   | Fix                                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The timeout stopped only make. Its children, such as npm, node and docker, kept running.                  | make starts in its own process group with `spawn`. After 840 s the step stops the whole group with `SIGKILL`, and fails only after the group exits (review round 3). |
| 2   | Layer 2 did not test that `bench-clean` keeps a name that contains the prefix but does not start with it. | A new volume of that type must stay. Its name starts with the project of the test, so the After hook removes it.                                                     |
| 3   | The reset scenario did not prove that the marker table existed before `make reset`.                       | The step checks `to_regclass` after it creates the table.                                                                                                            |
| 4   | Three help lines were too long, and the "Decision" heading was missing.                                   | The lines are wrapped, and the heading is back.                                                                                                                      |

## Review round 3 (2026-12-09)

A third review found 2 defects in the start of make. Both are fixed. Nothing has run yet.

| #   | Finding                                                                                                                          | Fix                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1   | The step timeout of quickpickle (900 s) came before the timer of make (900 s), so the After hook could run while make still ran. | The timer of make is 840 s. The step timeout stays 900 s.                                                     |
| 2   | make and the portal run in their own process groups, so Ctrl+C did not reach them.                                               | The steps keep the groups that run. On `SIGINT` or `SIGTERM`, and at exit, they send `SIGTERM` to each group. |

## Review round 4 (2026-12-09)

A fourth review found 2 defects. Both are fixed. Nothing has run yet.

| #   | Finding                                                                                          | Fix                                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `process.exit` throws in a Vitest worker, so the signal handler of round 3 did not end the run.  | The handler stops each group, runs `docker compose down --volumes` for each test project that still runs, then sends the signal again. A `Before` hook adds the project, and the `After` hook removes it. |
| 2   | The step that creates the marker table called make two times, so it could pass the step timeout. | One `make psql` call sends both statements.                                                                                                                                                               |

## Review round 5 (2026-12-09)

A fifth review found 2 defects. Both are fixed. Nothing has run yet.

| #   | Finding                                                                                                                          | Fix                                                                                                                    |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| M1  | The After hook removed the project from the set also when `docker compose down` failed, so the signal handler did not try again. | The hook removes the project only when the down ends with status 0 and no signal.                                      |
| L1  | The signal handler ran `docker compose down` while the stopped groups could still hold their containers.                         | The handler waits up to 10 s for the groups to end, sends `SIGKILL` to each group that still runs, then runs the down. |

## Review round 6 (2026-12-09)

A sixth review found 6 defects. All are fixed. `make format`, `make lint`, `make check` and
`make check-make` passed before these fixes. `make check-make-deep` passed 3 of 4 scenarios:
the benchmark scenario fails with "Connection terminated unexpectedly", also when
`make bench-micro STEP=validation` runs on the code of main, so that is a separate problem.

| #   | Finding                                                                                                                        | Fix                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | Any server refuses a wrong password with 401, so the 401 did not prove that the portal reached the test database.              | After the 401, `make down` stops the database, and the same sign-in must give 503.                                                      |
| M2  | The health check used the Unix socket, which the server opens while the init scripts run, so `make up` could return too early. | The health check uses TCP: `pg_isready -h 127.0.0.1`.                                                                                   |
| L1  | The Vitest test timeout could stop a long scenario before the step limits.                                                     | `testTimeout` is 0. Each step has its own limit.                                                                                        |
| L2  | A zombie group leader answered signal 0, so the handler waited the full 10 s.                                                  | A fixed wait of 2 s, then `SIGKILL` to each group, then the downs.                                                                      |
| L3  | A `*` or `?` in `BENCH_VOLUMES` was a pattern in the `case`.                                                                   | The prefix is quoted. Layer 1 has a row for it.                                                                                         |
| L4  | A stopped benchmark run left `base_partial`, and the next run stopped with an error that named `make bench-clean`.             | `qa/capacity.js` names `make bench-clean ALL=1`. A rebuild is not possible: the stopped build also left cluster roles (review round 7). |

## Review round 7 (2026-12-09)

The review read the code only. It found 1 medium and 1 low finding. Both are fixed.

| #   | Finding                                                                                                                               | Fix                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| M1  | The rebuild of `base_partial` (round 6, L4) fails, because the stopped build left cluster roles, and `0-roles.sql` creates them again | `qa/capacity.js` stops with an error that names `make bench-clean ALL=1` |
| L1  | The TCP health check fails during the whole first start, so a start of more than about 30 s marks the container unhealthy             | `compose.yaml` has `start_period: 300s` and `start_interval: 1s`         |

## Review round 8 (2026-12-09)

The review read the code only. It found 2 low findings. Both are fixed.

| #   | Finding                                                                                            | Fix                                                                                       |
| --- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| L1  | The repair message of a broken cache gave `make bench-clean ALL=1`, which deletes every kept cache | The message names the volume and gives `BENCH_VOLUMES=<volume>`, so only that volume goes |
| L2  | The outcome line and the index said that nothing ran                                               | Both give the results of the first runs                                                   |

## Review round 9 (2026-12-09)

The review read the code only. It found 2 low findings. Both are fixed.

| #   | Finding                                                                                             | Fix                                                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | The outcome line gave results of runs before the fixes of rounds 6 to 8                             | `make format`, `make lint`, `make check` and `make check-make-deep` ran again after round 9: layer 1 passes (10 tests), pgTAP passes, the SDK passes (39), and layer 2 passes 3 of 4. No `qa-make-*` container or volume stayed. |
| L2  | The repair message ended with a period after the command, so a copy with the period deleted nothing | The message ends with the bare command                                                                                                                                                                                           |

The failing scenario "Short benchmark runs write their reports" fails because a server
process stops with signal 11 (segmentation fault) in `SELECT qa_micro_measure ()` of the
`validation` step. `make bench-micro STEP=validation` fails the same way on main, so this
branch does not cause it.

## Merge with RFC 0058 (2026-12-10)

The branch of RFC 0058 renamed the project to eventlog and moved the values of the targets to
the settings. The tests changed with it:

- **Layer 2 environment.** The targets run in the root, so a `config.local.*` file or an
  `EVENTLOG_` variable of the developer would change a run. Each scenario removes all
  inherited `EVENTLOG_` variables and `ENV`, and sets `EVENTLOG_ENV=qa-make`, an environment
  with no config file (the steps refuse a `config.qa-make.*` file). The environment
  `defaults` is not used, because it ignores the variables, so the port of the test would not
  apply. The environment `local` is not used, because it reads `config.local.*`. The steps set
  `EVENTLOG_PG_PORT`, `EVENTLOG_PG_SSLMODE=disable` (the local database has no TLS; the local
  default of the loader applies only to `local`), `EVENTLOG_PG_SETUP_PASSWORD` (so make does
  not write the generated password of the developer), and `EVENTLOG_PORTAL_PORT` for the
  portal.
- **Docker Compose outside make.** `compose.yaml` stops without the `EVENTLOG_PG_` variables, so
  the `ps` and `down` calls of the steps give them, with the project name of the scenario.
- **Layer 1.** New rows for `ENV`, `EVENTLOG_ENV`, `config`, `config-init`, `qa-build` and
  `check-config`, and a scenario for an exported `ENV`, which the Makefile ignores. A name that
  the Makefile defines with a plain `=`, such as `SETTINGS`, is a macro and needs no row. A help
  part that starts with `./`, such as `./config`, is a script and not an alias.

After the merge, `make format`, `make lint` and `make check` pass: layer 1 passes 11 tests, pgTAP
passes, the SDK passes 44 and the config tests pass 39. `make check-make-deep` passes 3 of 4
scenarios. The benchmark scenario fails on the known server crash in the `validation` step. A
fable review of the merge at high effort found no defects.

## Server crash in the validation step (2026-12-11)

- **Hosts:** m3 (Intel i5-4670, 4 CPUs) and sds-01 (Intel i7-11700KF, 16 threads), both
  x86_64. The image is PostgreSQL 18.6 with plv8 3.2.4, built on the pinned 18.6 headers.
- **Before the fix:** `STEP=validation` crashed in each run: 3 of 3 on sds-01 (the kept logs
  show only "Connection terminated unexpectedly", because they ran before the log print),
  and in one kept run on m3. One direct read of the container log on m3 gave:
  `client backend (PID 617) was terminated by signal 7: Bus error`, `Failed process was
  running: SELECT qa_micro_measure () AS rounds;`. Signal 11 (segmentation fault) comes from
  the earlier runs on the Mac. Thus the crash is not specific to arm64.
- **Cause:** in one plv8 call, `plv8.prepare` after the first call of `connections_identify`
  stops the server process. The crash is at the same place in each run. Runs that were not
  kept showed that it does not depend on the number of prepared statements, the statement,
  or a garbage collection.
  `connections_identify` is a plv8 procedure with `SECURITY DEFINER`. The other plv8 calls
  before it, also `contract_validate` (plv8, not `SECURITY DEFINER`), do not cause it. A
  change of the plv8 user context is the probable cause. It is not proven.
- **Fix (benchmark only):** `qa_micro_measure ()` prepares all its statements before the
  first call of `connections_identify`. No code of `sql/` or `lineage/` calls `plv8.prepare`,
  so the system does not have this pattern. This change did not check whether a client
  login can run this pattern in a `DO` block or in a plv8 routine of its own. `PUBLIC` keeps
  `USAGE` on the language plv8, so it is probably possible.
- **Also:** a failed micro run prints the crash lines of the server log
  (`qa/server-log.js`). Before, the client saw only "Connection terminated unexpectedly".
- **`make up` on Linux (found in the same check):** `build.js` wrote `1-settings.sql` and
  `9-lineage.sql` with the umask of the user. With umask 077 the server in the container
  could not read them, and two scenarios of layer 2 failed. `build.js` now makes each init
  file readable (0644). The files hold no secret.
- **After the fix:** 3 of 3 runs of `STEP=validation` on sds-01 end with a report, with 40
  rounds for each design (`.agents/benchmarks/micro/segfault-010-sds01-fixed-run{1,2,3}.json`).
  `make check-make-deep` passes 4 of 4 scenarios on m3.
- **Rule:** in a plv8 routine, do not call `plv8.prepare` after a call of a plv8 routine
  with `SECURITY DEFINER`.

## Crash by a client login, and plv8 3.2.5 (2026-12-14, issue #3)

[Issue #3](https://github.com/superhero/eventlog/issues/3) asks whether plv8 3.2.5 fixes the
crash, and whether a client login can cause it.

- **Upstream.** plv8 [issue 606](https://github.com/plv8/plv8/issues/606) has the same cause:
  a cached plv8 function runs in the context of another user, after a `SECURITY DEFINER` call
  or a `SET ROLE`. [PR 615](https://github.com/plv8/plv8/pull/615) fixes it in the branch
  r3.2 (2026-09-14). The tag v3.2.5 (2026-09-21) has the fix: its `Changes` file says "fix
  crash when a cached function is run as a different user via security definer or set role,
  or after plv8_reset() (#606)". plv8 has no published security advisory.
- **RDS.** The [extension matrix](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html)
  gives plv8 3.2.4 for each RDS for PostgreSQL 18 version, 18.1 to 18.7. Only the preview of
  19 has 3.2.5. Thus an upgrade cannot be the fix for this system now (ADR A02).
- **A client login can stop a server process (3.2.4, proven).** In a disposable database of
  the current sources, a login with only `writer_log` ran this `DO` block:
  `plv8.execute('CALL connections_identify (NULL)'); plv8.prepare('SELECT 1')`. The server
  process stopped with signal 11, and PostgreSQL restarted all connections. `PUBLIC` had
  `USAGE` on the language plv8.
- **Fix (built).** `sql/1-extensions.sql` revokes `USAGE` on plv8 from `PUBLIC` and grants it
  to `owner_log`, which owns the plv8 routines. A routine needs no `USAGE` to run, and the
  registration of a contract, which creates a validator, still works. The setup stops if
  `PUBLIC` keeps `USAGE`, because on RDS a `REVOKE` without the privilege gives only a
  warning. The same `DO` block now fails with 42501, and `role-capabilities.sql` tests it.
  `make check` passes.
- **Not verified on RDS.** On RDS, `rds_superuser` is not a superuser. If RDS makes another
  role the owner of the language, the `REVOKE` has no effect there, and the setup stops with
  "PUBLIC can use the language plv8". An RDS instance must prove it (backlog item
  `rds-probes`).
- **plv8 3.2.5 (tested).** Two disposable databases of the current sources, one with plv8
  3.2.4 and one with 3.2.5, built from the `Dockerfile` with only the version changed. Each
  gave `USAGE` on plv8 back to `PUBLIC`, so the test is the original one, without the fix.
  - 3.2.4: the writer `DO` block stops the server process (signal 7 in this run, signal 11
    in the first run).
  - 3.2.5: the same `DO` block runs and returns its row. A second case, a function cached by
    the setup login and then a `DO` block as the writer (the `SET ROLE` case of issue 606),
    also runs.
  - 3.2.5: `make check-integration` passes with the QA image on 3.2.5 (1081 tests).
  - Not run: `STEP=validation` without its workaround. The `DO` block is the same pattern,
    and 3.2.5 cannot be used on RDS for PostgreSQL 18 now.
- **Upgrade later.** When RDS for PostgreSQL 18 offers plv8 3.2.5, move the pin to 3.2.5. The
  `Dockerfile` then needs no other change. Keep the `REVOKE`: the version is not the
  security boundary.
- **The upgrade is not a security proof.** The fix keeps a client login out of plv8 code. It
  does not depend on the version of plv8.

## `make check-deep` on main after the merge (2026-12-16)

This section records the first runs of `make check-deep` on main after the merge with
RFC 0058, on the workstation m3 (4 CPUs). No other check of this repository ran. Other
services on the host gave a load of about 5 to 11.

- **Safety:** no recipe of `check-portal`, `chaos` or `check-make-deep` removes a volume of
  the Compose project `eventlog`. The portal and chaos tests use testcontainers. The make
  target tests use their own projects `qa-make-<random>`, and remove only these. After the
  runs, `eventlog_data` and the `eventlog-bench-` volumes were still there.
- **Run 1 (793 s, failed, not a full run):** it stopped in `make chaos`, before
  `make check-make-deep`. `make chaos` failed 2 of 9 tests, the two examples of "The
  connection watcher moves the work of a killed consumer in a quiet group". The step read the
  interval from `every => '<n> seconds'` in the job command, but since RFC 0058 each run of
  the watcher reads the setting `connection_watcher.interval_ms`. Fixed as a defect: the step
  reads the setting. `make chaos` then passed 9 of 9 (93 s).
- **Run 2 (956 s, passed):** `make check` (self-test 11, integration, SDK 44, config 39 and
  the other suites), `make check-portal` (46 tests and 10 browser tests), `make chaos`
  (9 of 9) and `make check-make-deep` (4 of 4 scenarios).
- **Cost:** process time about 31 minutes with the fix (two runs of `make check-deep`, one of
  them full, and one run of `make chaos`). The estimate of 40 minutes for one run was high:
  one full run takes about 16 minutes (956 s). AI work: about 100k tokens.
