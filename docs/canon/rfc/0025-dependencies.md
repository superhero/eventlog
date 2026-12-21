# RFC 0025: Dependencies

2026-11-18 to 2026-12-21 · Developer and Claude Code · Outcome: ADR A08, SOP 0012; audit of
2026-12-21: no critical finding

- **Developer:** fewer dependencies is better, but the project must depend on the best
  tool for the job. A balance.
- **Outcome:** ADR A08 states the principle. SOP 0012 is the procedure for adding,
  removing and reviewing a dependency. `make depend-update` rewrites the lock file, and
  `make depend-audit` lists known vulnerabilities.
- **`underscore` (RFC 0008):** removed, then restored on 2026-11-18. The search found no use
  in our code, and the deprecated avro-js validator was wrongly taken as not bundled.
  `avro-js/etc/browser/avro.js` loads it, and it loads `underscore`. `make check` passed
  because `node_modules` still held the package. A clean install, in a benchmark worktree,
  failed to build. SOP 0012 now requires a clean install before a removal is committed.

- **`shellcheck` (2026-12-16, issue #15):** `make lint` had no check of the Bash entry point
  of the reservation service, which runs as root. Candidates: `bash -n`, which finds only
  syntax errors, and ShellCheck, which also finds quoting and word-splitting defects. The
  Debian package of the tools image (`shellcheck=0.9.0-1`) adds no npm package and no
  download at lint time.

## Inventory (2026-11-18)

| Package                                  | Kind    | Used by                                                                              | Why                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ajv`                                    | runtime | `src/plv8/ajv.js`                                                                    | JSON Schema validation in plv8 (ADR D01, D03)                                                                                                                                                                                                                                        |
| `avro-js`                                | runtime | `src/plv8/avro.js`                                                                   | Avro validation in plv8 (ADR D01)                                                                                                                                                                                                                                                    |
| `buffer`, `process`, `util`              | runtime | Avro bundle                                                                          | browser shims for Node.js modules that avro-js needs                                                                                                                                                                                                                                 |
| `underscore`                             | runtime | Avro bundle                                                                          | the deprecated avro-js validator, which the browser entry loads                                                                                                                                                                                                                      |
| `esbuild`                                | build   | `build.js`                                                                           | bundles the validators for plv8                                                                                                                                                                                                                                                      |
| `pg`                                     | build   | `make config` (`src/config/cli.js`), the admin portal bundle, integration, benchmark | PostgreSQL client                                                                                                                                                                                                                                                                    |
| `pg-connection-string`                   | build   | `src/config/settings.js`: `make config`, `build.js`, the admin portal bundle         | reads `pg.url` with the parser of node-postgres, so the loader, `make config` and the portal read the same target (RFC 0058). The pin must equal the version that `pg` resolves: `make lint` fails when `package-lock.json` has `node_modules/pg/node_modules/pg-connection-string`. |
| `yaml`                                   | build   | `src/config/settings.js`: `make config`, `build.js`, the admin portal bundle         | reads the config files in the YAML format (RFC 0058)                                                                                                                                                                                                                                 |
| `@testcontainers/postgresql`             | QA      | integration, benchmark                                                               | disposable databases                                                                                                                                                                                                                                                                 |
| `testcontainers`                         | QA      | integration                                                                          | Docker networks and a client container for the failed-host probe (RFC 0028). Already in the tree under `@testcontainers/postgresql`, at the same version.                                                                                                                            |
| `eslint`, `@stylistic/eslint-plugin`     | QA      | lint                                                                                 | JavaScript checks                                                                                                                                                                                                                                                                    |
| `markdownlint-cli2`                      | QA      | lint, format                                                                         | Markdown checks, and the alignment of the tables (RFC 0060)                                                                                                                                                                                                                          |
| `acorn`                                  | QA      | SQL and JavaScript checks                                                            | parses JavaScript                                                                                                                                                                                                                                                                    |
| `squawk-cli`                             | QA      | lint                                                                                 | SQL migration checks                                                                                                                                                                                                                                                                 |
| `shellcheck` (`qa/Dockerfile.tools`)     | QA      | lint                                                                                 | checks the tracked shell scripts, such as the reservation service of `qa/host/` (2026-12-16, issue #15)                                                                                                                                                                              |
| `typescript`                             | build   | `src/sdk/`                                                                           | compiles the SDK and checks its types (RFC 0046)                                                                                                                                                                                                                                     |
| `@types/pg`, `@types/node`               | build   | `src/sdk/`                                                                           | types of node-postgres and Node.js for the SDK (RFC 0046)                                                                                                                                                                                                                            |
| `vitest`, `vite`                         | QA      | `make check-sdk`                                                                     | test runner for the SDK (RFC 0047)                                                                                                                                                                                                                                                   |
| `quickpickle`                            | QA      | `make check-sdk`                                                                     | runs the feature files in `tests/sdk/` as Vitest tests (RFC 0047)                                                                                                                                                                                                                    |
| `svelte`, `@sveltejs/vite-plugin-svelte` | build   | `src/portal/web/`                                                                    | the browser part of the admin portal, built with Vite (RFC 0054)                                                                                                                                                                                                                     |
| `echarts`                                | build   | `src/portal/web/`                                                                    | the charts of the Overview (RFC 0054). Only the used charts are bundled.                                                                                                                                                                                                             |
| `material-symbols`                       | build   | `src/portal/web/`                                                                    | the Material Symbols Rounded icons as a local font, so the portal loads nothing from another host (RFC 0054)                                                                                                                                                                         |
| `@playwright/test`                       | QA      | `make check-portal`                                                                  | browser tests of the portal, in the installed Google Chrome (RFC 0054)                                                                                                                                                                                                               |

## Audit (2026-11-18)

- `make depend-audit`: 11 findings (9 moderate, 2 high), all in QA tools: `glob`,
  `minimatch` and `picomatch` under testcontainers and ESLint. None in a runtime package.
- npm's fix downgrades testcontainers and the ESLint plugin to older major versions. Not
  applied. The tools only read the project's own files. Wait for upstream releases.

## Audit (2026-12-21, issue #27)

- **Before:** `make depend-audit` reported 18 findings (2 critical, 12 moderate, 4 low), all
  in build and QA tools. None is in the plv8 bundles, the SDK or the portal bundles.
- **After:** 8 findings (4 moderate, 4 low), none critical and none high.

| Package                                                        | Severity | Brought in by                                                     | Decision                                                                                                 |
| -------------------------------------------------------------- | -------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `vite` 8.3.2                                                   | critical | direct                                                            | Update to 8.4.4. 8.3.7 and later have the fix.                                                           |
| `cross-spawn` 7.0.6                                            | critical | `eslint`; `glob` under `testcontainers`                           | Update to 7.1.2 with `overrides`.                                                                        |
| `minimatch` 10.2.6 and 9.0.9                                   | moderate | `eslint`, `@eslint/config-array`; `glob` under `testcontainers`   | Update `eslint` to 10.17.0. The lock file resolves `minimatch` 11.0.21.                                  |
| `glob` 10.5.0, with `archiver`, `archiver-utils`, `zip-stream` | moderate | `testcontainers` 12.2.1 > `archiver` 7.0.1                        | Update `testcontainers` and `@testcontainers/postgresql` to 12.2.3, which use `tar-fs` and `tar-stream`. |
| `uuid` 11.0.5                                                  | moderate | `quickpickle` > `@cucumber/messages` 27.2.0                       | Wait for upstream.                                                                                       |
| `katex` 0.16.47                                                | low      | `markdownlint-cli2` > `markdownlint` > `micromark-extension-math` | Wait for upstream.                                                                                       |

- **`overrides`:** `cross-spawn` 7.1.2. `eslint` 10.17.0 permits `^7.0.6`, and
  `make depend-update` keeps a locked version that is in the range. Thus no pin brings the
  fix. Remove the entry when the range of `eslint` excludes 7.1.0 and earlier.
- **`uuid`:** the finding is in v3, v5 and v6 with a buffer. `@cucumber/messages` calls only
  v4. `quickpickle` 1.12.0 has the same range. The fixed 11.1.1 is outside the exact range of
  `@cucumber/messages`, so no override.
- **`katex`:** `markdownlint` loads only the syntax part of `micromark-extension-math`, which
  does not load `katex`. The fixed 0.18.2 is outside `^0.16`. The fix of npm is a downgrade
  to `markdownlint-cli2` 0.16.0. Not applied.
- **Why the findings cannot be used here:** the scripts run only `vite build`, and Vitest
  runs the Vite server in middleware mode with no port. `cross-spawn` has a finding on
  Windows only. `minimatch` and `glob` read only the files and the patterns of this project.
- **Lock file:** `rolldown` changes from 1.2 to 1.5.1, so the web bundle of the portal can
  change. `testcontainers` 12.2.3 removes 6 packages from the tree.
- **Checks:** `make depend`, `make portal` and `make check-deep` (1,053 s)
  passed. Not run:
  `make bench-latency` and the registration step of `make bench-micro`, which use the changed
  copy path of `testcontainers`. They use the same call as the sites that ran.
- **Effect on the benchmarks:** `package-lock.json` is in the structure hash of
  `qa/capacity.js`. Thus the next benchmark run builds new seeds in a new volume.
