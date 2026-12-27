# The project interface (ADR A04, SOP 0007). package.json only defines the Node.js
# commands used below.

PROFILE ?= smoke
OUTPUT ?=
# The environment of the settings: config.$(ENV).json, .yaml or .ini in the root (RFC 0058).
# ENV comes only from the command line (make up ENV=staging), else from EVENTLOG_ENV, else it is
# local. The shell variable ENV names the start file of sh (POSIX), so an exported ENV is not
# used (RFC 0058, review round 2).
ifneq ($(origin ENV),command line)
ENV := $(or $(EVENTLOG_ENV),local)
endif
# The name prefix of the volumes that make bench-clean deletes. It must not be empty.
BENCH_VOLUMES ?= eventlog-bench-

# Sets the EVENTLOG_ variables of the process keys from the config of ENV, for the targets that
# run Docker Compose or psql. The assignment stops the recipe when the config has an error. The
# loader gives the local environment no TLS to the database by default (x-local-default).
SETTINGS = settings="$$(EVENTLOG_ENV=$(ENV) npm run --silent config -- env)" && eval "$$settings" &&

.PHONY: all build depend deps depend-update depend-audit sdk check check-deep test lint check-integration check-sdk check-config check-selftest check-make check-make-deep check-hint-plan chaos \
	config config-init upgrade qa-build format fmt format-check fmt-check sql js md portal portal-up portal-image check-portal images images-qa images-hint-plan bench benchmark bench-micro bench-latency bench-compare bench-clean up start down stop \
	reset psql logs backlog clean mostlyclean distclean cleandir realclean help

all: node_modules/.package-lock.json
	EVENTLOG_ENV=$(ENV) npm run build

# The build of QA: config.default.json only. The environment "defaults" reads no config file and
# no variable, so a config of the developer never changes what the tests load (RFC 0058). Each
# target builds before it uses build/: make up and make reset build with ENV again.
qa-build: node_modules/.package-lock.json
	EVENTLOG_ENV=defaults npm run build

# Applies the config of ENV to the database: one event for each changed setting, in one
# transaction (RFC 0058). ./config runs it too. The login of pg.login needs writer_setting.
config: node_modules/.package-lock.json
	npm run --silent config -- apply --env $(ENV)

# Asks one question for each setting, and writes config.$(ENV).json (RFC 0058). ./config init
# runs it too.
config-init: node_modules/.package-lock.json
	npm run --silent config -- init --env $(ENV)

# Replaces the routines of the database that differ from lineage/ with the build settings of ENV
# (RFC 0058). The login of pg.login needs deriver_log, reader_aggregate and writer_setting.
upgrade: node_modules/.package-lock.json
	npm run --silent config -- upgrade --env $(ENV)

node_modules/.package-lock.json: package.json package-lock.json
	npm ci

depend:
	npm ci

# Rewrites package-lock.json from package.json without running install scripts. The
# next target that needs node_modules installs from the new lock file.
depend-update:
	npm install --package-lock-only --ignore-scripts

# Lists known vulnerabilities in the locked dependencies. It changes nothing.
depend-audit:
	npm audit

# Compiles the TypeScript SDK into dist/. The compiler also checks its types.
sdk: node_modules/.package-lock.json
	npm run sdk:build

check: check-selftest check-make lint check-integration check-sdk check-config

# The deep check adds the slow suites that run only on demand: the portal, the chaos test and
# the targets that start containers.
check-deep: check check-portal chaos check-make-deep

lint: qa-build sdk
	npm run qa:static

check-integration: qa-build
	npm run qa:integration $(if $(ONLY),-- --only $(ONLY))

# The feature files in tests/sdk are the tests of the SDK (RFC 0047). The compiler checks
# the steps first, then Vitest runs the scenarios on one disposable database.
check-sdk: qa-build
	npm run test:sdk:types
	npm run test:sdk

# The config commands of RFC 0058 as processes: ./config and the plans of the make targets with
# make -n, get, env, the wizard, and apply on a disposable database (RFC 0059).
check-config: qa-build
	npm run test:config:types
	npm run test:config

# The chaos test of RFC 0057: stand-in consumers and a producer, as real processes, killed at
# random times. The stand-ins import the SDK from dist/, so sdk builds it first. EVENTS, KILLS
# and SEED change the size and the random values of the run.
chaos: qa-build sdk
	npm run test:chaos:types
	$(if $(EVENTS),CHAOS_EVENTS=$(EVENTS)) $(if $(KILLS),CHAOS_KILLS=$(KILLS)) $(if $(SEED),CHAOS_SEED=$(SEED)) npm run test:chaos

# The admin portal (RFC 0051): tsc checks the types of the server part, esbuild bundles it with
# the SDK and pg, and Vite builds the browser part. The output is build/portal/.
portal: node_modules/.package-lock.json
	npm run portal:types
	npm run portal:server
	npm run portal:web

# Starts the portal on http://localhost:8080 against the database of ENV. Only here the cookie
# is sent without TLS. Only ENV=local has no TLS to the database by default, from the loader.
portal-up: portal
	EVENTLOG_ENV=$(ENV) EVENTLOG_PORTAL_HOST=127.0.0.1 EVENTLOG_PORTAL_INSECURE_COOKIE=true npm run portal:start

portal-image: portal
	docker build -f src/portal/Dockerfile -t eventlog-portal:local .

# The server features run with Vitest, and the browser tests with Playwright in the installed
# Google Chrome. Both start a disposable database, as check-sdk does.
check-portal: qa-build portal
	npm run test:portal:types
	npm run test:portal
	npm run test:portal:browser

check-selftest: node_modules/.package-lock.json
	npm run qa:selftest

# The plan of each target and variable, with make -n (RFC 0059, layer 1). It runs no command of
# a target, so it needs no Docker.
check-make: node_modules/.package-lock.json
	npm run test:make:types
	npm run test:make

# The targets that start containers, each in a Docker Compose project of the test, and short
# benchmark runs (RFC 0059, layer 2). It never touches the database of make up.
check-make-deep: node_modules/.package-lock.json
	npm run test:make:types
	npm run test:make:deep

# make format and make format-check run all formatters. Names of formatters after the target
# select some of them: make format md, make format-check sql js. The names are goals of make,
# so each has an empty rule, which stops when no format target is a goal.
FORMATTERS = sql js md
FORMAT_SELECTED = $(or $(filter $(FORMATTERS),$(MAKECMDGOALS)),$(FORMATTERS))

format: node_modules/.package-lock.json
	$(if $(filter sql,$(FORMAT_SELECTED)),npm run qa:format -- --only sql)
	$(if $(filter js,$(FORMAT_SELECTED)),npm run qa:format -- --only js)
	$(if $(filter md,$(FORMAT_SELECTED)),npm run qa:markdown:fix)

format-check: node_modules/.package-lock.json
	$(if $(filter sql,$(FORMAT_SELECTED)),npm run qa:format:check -- --only sql)
	$(if $(filter js,$(FORMAT_SELECTED)),npm run qa:format:check -- --only js)
	$(if $(filter md,$(FORMAT_SELECTED)),npm run qa:markdown)

sql js md:
	$(if $(filter format format-check fmt fmt-check,$(MAKECMDGOALS)),,$(error $@ selects a formatter: use make format $@ or make format-check $@))
	@:

# The application image takes the settings of ENV. The QA image takes the defaults only, so the
# recipe builds build/ again for it.
# The tag of the QA database image. The adapter can give each clone its own tag (RFC 0072).
QA_POSTGRES_IMAGE ?= eventlog-qa-postgres:local

images: all
	$(SETTINGS) docker compose build
	docker build -f qa/Dockerfile.tools -t eventlog-qa-tools:local .
	EVENTLOG_ENV=defaults npm run build
	docker build --target qa -t $(QA_POSTGRES_IMAGE) .

images-qa: qa-build
	docker build --target qa -t $(QA_POSTGRES_IMAGE) .

# The version of pg_hint_plan in the optional image of RFC 0040. The default is the version of RDS
# for PostgreSQL 18.6. No other target uses this image, unless QA_POSTGRES_IMAGE names it.
HINT_PLAN_VERSION ?= 1.8.0

images-hint-plan:
	docker build -f qa/Dockerfile.hint-plan --build-arg BASE=$(QA_POSTGRES_IMAGE) --build-arg HINT_PLAN_VERSION=$(HINT_PLAN_VERSION) -t eventlog-qa-hint-plan:$(HINT_PLAN_VERSION) .

check-hint-plan: qa-build
	npm run qa:hint-plan -- eventlog-qa-hint-plan:$(HINT_PLAN_VERSION) $(HINT_PLAN_VERSION)

bench: qa-build
	npm run qa:capacity -- --profile $(PROFILE) $(if $(OUTPUT),--output $(OUTPUT)) $(if $(ONLY),--only $(ONLY)) $(if $(VARIANT),--variant $(VARIANT)) \
		$(if $(filter 1,$(PLANS_ONLY)),--plans-only) $(if $(RANDOM_PAGE_COST),--random-page-cost $(RANDOM_PAGE_COST)) \
		$(if $(filter 1,$(JOBS)),--jobs) $(if $(WRITERS),--writers $(WRITERS)) $(if $(REPETITIONS),--repetitions $(REPETITIONS)) \
		$(if $(filter 1,$(EXPLAIN)),--explain) $(if $(PROBE),--probe $(PROBE)) \
		$(if $(AUTOANALYZE_OFFSET_MS),--autoanalyze-offset-ms $(AUTOANALYZE_OFFSET_MS)) \
		$(if $(CPUSET),--cpuset $(CPUSET)) $(if $(CGROUP_PARENT),--cgroup-parent $(CGROUP_PARENT)) $(if $(CPU),--cpu $(CPU)) $(if $(MEMORY),--memory $(MEMORY)) \
		$(if $(BENCH_CACHE),--cache $(BENCH_CACHE)) $(if $(RATES),--rates $(RATES)) $(if $(HOLD),--hold-seconds $(HOLD)) \
		$(if $(WARM),--warm-seconds $(WARM)) $(if $(CONTROL),--control $(CONTROL)) $(if $(QUEUE),--queue $(QUEUE)) \
		$(if $(LIFECYCLE_ROWS),--lifecycle-rows $(LIFECYCLE_ROWS)) $(if $(filter 1,$(PILOT)),--pilot)

bench-compare: node_modules/.package-lock.json
	$(if $(REFERENCE),,$(error REFERENCE=<report file> is required))
	$(if $(REPORT),,$(error REPORT=<report file>[,<rerun file>] is required))
	npm run qa:capacity:compare -- --reference $(REFERENCE) --report $(REPORT) $(if $(MARGIN),--margin $(MARGIN)) $(if $(filter 1,$(ALL)),--all) \
		$(if $(MODE),--mode $(MODE)) $(if $(VARY),--vary $(VARY))

# The step plv8-memory uses the SDK of dist/ (RFC 0072).
bench-micro: qa-build sdk
	npm run qa:microbench -- $(OUTPUT) $(if $(MAX_CONNECTIONS),--max-connections $(MAX_CONNECTIONS)) $(if $(STEP),--step $(STEP)) $(if $(SIZES),--sizes $(SIZES)) $(if $(CPU),--cpu $(CPU)) $(if $(CELLS),--cells $(CELLS)) $(if $(BUDGET),--budget $(BUDGET)) $(if $(CPUSET),--cpuset $(CPUSET)) $(if $(CGROUP_PARENT),--cgroup-parent $(CGROUP_PARENT)) $(if $(MEMORY),--memory $(MEMORY)) $(if $(NEIGHBOR),--neighbor $(NEIGHBOR)) $(if $(SESSIONS),--sessions $(SESSIONS))

bench-latency: qa-build
	npm run qa:latency -- $(if $(OUTPUT),--output $(OUTPUT)) $(if $(BASELINE),--baseline $(BASELINE)) $(if $(CLASS),--class $(CLASS)) \
		$(if $(CPUSET),--cpuset $(CPUSET)) $(if $(CGROUP_PARENT),--cgroup-parent $(CGROUP_PARENT)) $(if $(CPU),--cpu $(CPU)) $(if $(MEMORY),--memory $(MEMORY))

# The filter of docker volume ls matches any part of a name, so the case keeps only the names
# that start with the prefix. The quotes make a * or ? in the prefix a plain character. An empty
# prefix would match each volume.
bench-clean: qa-build
	$(if $(BENCH_VOLUMES),,$(error BENCH_VOLUMES must not be empty: it is the name prefix of the volumes that make bench-clean deletes))
	keep=$$(npm run --silent qa:capacity -- --print-volume); \
	if [ -z "$$keep" ]; then echo "bench-clean: the volume of the current structure is not known, so nothing is deleted" >&2; exit 1; fi; \
	for volume in $$(docker volume ls -q --filter name=$(BENCH_VOLUMES)); do \
	  case "$$volume" in "$(BENCH_VOLUMES)"*) ;; *) continue ;; esac; \
	  if [ "$(EXACT)" = 1 ] && [ "$$volume" != "$(BENCH_VOLUMES)" ]; then continue; fi; \
	  case "$$volume" in "$$keep"|"$$keep"-*) [ "$(ALL)" = 1 ] || continue ;; esac; \
	  docker volume rm $$volume; \
	done

up: all
	docker image inspect eventlog-postgres:latest > /dev/null
	$(SETTINGS) docker compose up -d --no-build --pull never --wait

down: node_modules/.package-lock.json
	$(SETTINGS) docker compose down

reset: all
	docker image inspect eventlog-postgres:latest > /dev/null
	$(SETTINGS) docker compose down -v
	$(SETTINGS) docker compose up -d --no-build --pull never --wait

# Without a terminal, for example with SQL on stdin, exec must not allocate one (-T).
psql: node_modules/.package-lock.json
	$(SETTINGS) docker compose exec $$([ -t 0 ] || echo -T) postgres sh -c 'psql -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'

logs: node_modules/.package-lock.json
	$(SETTINGS) docker compose logs --tail 200 postgres

backlog: node_modules/.package-lock.json
	npm run backlog

clean:
	rm -rf build dist

distclean: clean
	rm -rf node_modules

# Aliases for names other conventions use for the same operation.
build: all
deps: depend
test: check
fmt: format
fmt-check: format-check
benchmark: bench
start: up
stop: down
mostlyclean: clean
cleandir: distclean
realclean: distclean

define HELP
eventlog: everything runs through make. Do not run npm, node, docker or
docker compose directly; if something is missing, add a target (SOP 0007).
Aliases are shown after "|": other conventions' names for the same thing.

SETUP
  make depend | deps
      Installs the exact dependencies from package-lock.json.
      When: on a fresh checkout, or after package.json changes. Other targets
      run it automatically when the lock file is newer than node_modules.
  make depend-update
      Rewrites package-lock.json to match package.json, without installing.
      When: after adding, removing or changing a dependency in package.json
      (SOP 0012). Commit both files together.
  make depend-audit
      Lists known vulnerabilities in the locked dependencies. Changes nothing.
      When: before adding or updating a dependency, and when reviewing them
      (SOP 0012). A finding in a runtime package matters more than one in a
      QA tool.
  make images
      Builds the PostgreSQL/plv8 application image and the two QA images.

  make images-qa
      Builds only the QA PostgreSQL image, so the application image that make up
      uses does not change. Use it in a worktree. QA_POSTGRES_IMAGE gives
      the tag of the QA PostgreSQL image (default eventlog-qa-postgres:local);
      each QA target reads the same variable (RFC 0072).
      When: once per machine, and after changing Dockerfile or qa/Dockerfile.tools.
      Why: check, bench and up need them. The first build compiles plv8 with
      half the CPUs and can take an hour; later builds reuse that layer.
  make images-hint-plan [HINT_PLAN_VERSION=n]
      Builds the image eventlog-qa-hint-plan:<version>: the QA PostgreSQL image
      (QA_POSTGRES_IMAGE) with pg_hint_plan built and preloaded (RFC 0040). The
      default version is 1.8.0, as on RDS for PostgreSQL 18.6.
      When: before make check-hint-plan. To turn the extension on in another QA
      target, give it the image, for example
      make check-integration QA_POSTGRES_IMAGE=eventlog-qa-hint-plan:1.8.0.
      Why: the extension is not accepted, so no other image has it.

BUILD
  make | make all | build [ENV=<env>]
      Bundles Ajv and Avro and assembles build/init/ from sql/ and lineage/,
      with the settings of ENV (default local, RFC 0058).
      ENV is read only from the command line, for example make up ENV=staging,
      or from the variable EVENTLOG_ENV. The shell variable ENV names the
      start file of sh, so make does not use an exported ENV.
      When: rarely by hand; every target below that needs it builds it first.

CONFIG (RFC 0058)
  make config [ENV=<env>] | ./config [--env=<env>]
      Applies the settings of ENV to the running database: one event for
      each runtime setting that differs, all in one transaction. Then it
      reports each build setting, and each server and database parameter,
      that differs from the config. A build setting changes only with the
      setup of a new database or with make upgrade.
      A value comes from its variable EVENTLOG_<SECTION>_<NAME> first, then
      from config.<env>.json, .yaml or .ini in the root, then from
      config.default.json. The login of pg.login needs writer_setting.
      The environment local has no TLS to the database by default; set
      pg.sslmode to change it.
      When: after a change of a config file or a variable.
  make upgrade [ENV=<env>]
      Replaces each routine of the running database whose definition is not
      the one of lineage/ with the build settings of ENV. It appends one
      event for each, all in one transaction, and none when nothing differs.
      It keeps the data, the subscriptions, the jobs and the values of the
      runtime settings.
      It changes only routines. When another object of the lineage is new or
      different, it stops and changes nothing (RFC 0030). It also stops when
      the database has a value that the config does not set, or a value that
      it cannot find in a routine of an earlier release. The message gives
      each such key: set it in the config, also when you want the default.
      It does not compare sql/.
      The login of pg.login needs deriver_log, reader_aggregate and
      writer_setting.
      When: after a change of a build setting, on a database with data. Make
      a new database with make up or make reset instead during development.
  make config-init [ENV=<env>] | ./config init [--env=<env>]
      Asks one question for each setting, with its description and range,
      and writes config.<env>.json. Empty input takes the variable, or the
      default when the variable is not set. A secret is not shown; give its
      value, or file:<path> for a file that holds it.
      When: to make the config of a new environment.
      Why: git ignores config.<env>.*, so each machine keeps its own. Only
      config.default.json and config.schema.json are in git. Add a setting
      with SOP 0016.

SDK
  make sdk
      Compiles the TypeScript SDK in src/sdk into dist/, and checks its types.
      When: after changing src/sdk. lint and check-integration run it first.
      Why: the SDK has a typed function for each routine that lineage/ grants
      to a client role. lint fails when a grant has no function, and
      check-sdk tests each function on a disposable database.

QUALITY
  make check | test
      Routine QA: check-selftest, check-make, lint, check-integration,
      check-sdk, check-config. Each QA target builds from config.default.json
      only (qa-build), so a config of an environment never changes the tests.
      When: before every commit, and after any change to sql/, lineage/, src/plv8 or build.js.
      Why: it is the same gate CI runs, in throwaway containers, so it never
      touches your database.
  make check-deep
      Deep QA: check, then check-portal, chaos and check-make-deep.
      When: only for a deeper analysis, for example after a change to
      src/portal, the closure, the recovery modes or the connection watcher.
      The routine check does not run these slow suites.
  make lint
      Static checks only: formatting, layout, SQLFluff, Squawk, ShellCheck,
      JavaScript, Markdown (markdownlint, RFC 0060) and feature coverage: each scenario names its test, and each test has
      a scenario (SOP 0013).
      When: while iterating; much faster than check, and needs no database.
  make check-integration [ONLY=<probe>[,<probe>]]
      Initializes a disposable PostgreSQL and runs integration and pgTAP tests.
      When: when the SQL is clean but you need to know it behaves.
      ONLY=pacer runs only the named integration probes, after the same build
      and pgTAP tests. They run in the fixed order of qa/integration.js, not
      in the order given. Use it to repeat one probe, such as a flaky one, in
      about a minute. A wrong name fails and lists the probe names. Probes
      that read what earlier probes left, such as the replay probes, need
      those too. make check ONLY=... passes ONLY on, so it is a partial check:
      use it only to iterate, never as the gate before a commit.
  make check-sdk
      Runs the feature files in tests/sdk with Vitest, on one disposable
      PostgreSQL. Each scenario is a test, and the *.steps.ts files define
      the steps. The compiler checks the steps first.
      When: after changing src/sdk, tests/sdk, or a routine that the SDK calls.
      Why: the feature files are the specification of the SDK, and they run.
      Needs the QA image from make images-qa, as check-integration does.
  make check-config
      Runs the feature files in tests/config with Vitest: ./config and the
      plans of make config and make up (make -n), get, env, the wizard
      through stdin, and apply on one disposable PostgreSQL (RFC 0059).
      build.feature builds with its own config, and starts a disposable
      PostgreSQL from that build (RFC 0058).
      When: after changing src/config, config.schema.json, build.js, ./config
      or the targets that read the settings.
      Needs the QA image from make images-qa, as check-sdk does.
  make check-hint-plan [HINT_PLAN_VERSION=n]
      Answers the open questions of RFC 0040 on two disposable PostgreSQL with
      pg_hint_plan, and fails when an answer is not the recorded one. It measures
      no time. About half a minute. make check does not run it.
      When: after a new version of pg_hint_plan, or before a decision on it.
      Needs the image from make images-hint-plan.
  make qa-build
      Builds build/ from config.default.json only, with no config file and
      no variable (the environment "defaults"). The QA targets run it.
  make chaos [EVENTS=n] [KILLS=n] [SEED=n]
      Runs the chaos test of RFC 0057, tests/chaos/consumers.feature, on one
      disposable PostgreSQL. Stand-in consumers and a stand-in producer run as
      real processes that use the SDK. The test kills them with SIGKILL or
      pg_terminate_backend, starts new ones, and checks the outcome of each
      event: finalized once, or a dead letter with a cause that the recovery
      mode allows, and a task two times only with DLQ_RECOVERY. The scenarios
      print their numbers. About one minute. EVENTS and KILLS set the size of
      the last scenario. SEED is the base seed (default 57). Each scenario
      derives its own seed from it, and prints both seeds when it starts. For
      the other defaults, see tests/chaos/consumers.feature.
      When: after changing src/sdk, the closure, the recovery modes or the
      connection watcher, and with a large EVENTS and KILLS before a merge.
      Why: only real processes that die show how a consumer loses its work.
      Needs the QA image from make images-qa, as check-sdk does.
  make check-portal
      Builds the admin portal, then runs the feature files in tests/portal with
      Vitest and the browser tests in tests/portal/browser with Playwright.
      Each starts a disposable PostgreSQL and a portal server.
      When: after changing src/portal, src/sdk or tests/portal.
      Needs the QA image from make images-qa, and Google Chrome: Playwright
      uses the installed Chrome, so it downloads no browser.
  make check-selftest
      Tests the QA tooling itself (formatter, layout rules).
      When: after changing anything under qa/.
  make check-make
      Runs tests/make/make.feature: make -n prints the commands of each
      target with and without its variables, and the test examines them
      (RFC 0059). A target without a help entry, an alias with other commands
      than its target, or a variable that does not reach its command fails.
      It runs no command of a target, so it needs no Docker. A few seconds.
      When: after changing the Makefile. make check runs it.
  make check-make-deep
      Runs tests/make/targets.feature: up, psql, logs, reset, down,
      portal-up, bench-clean and short benchmark runs (RFC 0059). Each test
      uses its own Docker Compose project, port and volumes, and removes them
      at the end, so the database of make up stays as it is.
      When: make check-deep runs it, when no other load runs on the machine.
      Needs the image from make images and the QA images.
  make format | fmt [sql] [js] [md]
      Runs all formatters. Names select some of them, for example
      make format md.
        sql  the authored SQL files, with the plv8 JavaScript in their bodies
        js   the authored JavaScript files, with the SQL that they embed
        md   the Markdown files: markdownlint fixes, and aligned tables
             (RFC 0060)
      When: before lint, whenever lint reports formatting differences.
  make format-check | fmt-check [sql] [js] [md]
      Runs the same formatters, but only reports the differences. It writes
      nothing.
  make backlog
      Lists the items of docs/backlog in their order. The positions in the
      file names are decimal numbers, so ls shows 10 before 2. It also
      reports each name that breaks the rules of docs/backlog/README.md.
      When: before you add, move or remove an item.

DATABASE (local development, Docker Compose)
  make up | start
      Starts PostgreSQL on localhost:5432 and waits until it is ready.
      Data is kept between runs. The variable EVENTLOG_PG_PORT of the
      environment changes the port, and COMPOSE_PROJECT_NAME gives another
      database.
  make psql
      Opens a SQL shell on the running database as the setup login
      (pg.setup_login, default eventlog_admin). SQL on
      stdin also works: echo 'SELECT 1;' | make psql.
  make logs
      Shows the last 200 lines of the database log.
      When: up failed, or initialization did not do what you expected.
  make down | stop
      Stops the database. Data is kept.
  make reset
      Deletes all database data and initializes from the current sql/.
      When: only when you want your local database rebuilt from scratch.
      Why: initialization runs only on an empty volume, so SQL changes reach a
      running database only through reset. QA never needs it.

ADMIN PORTAL (RFC 0051)
  make portal
      Builds the portal into build/portal/: the server part (server.js) and
      the browser part (web/). tsc checks the types of the server part first.
  make portal-up
      Starts the portal on http://localhost:8080, against the database of
      make up. EVENTLOG_PG_PORT=n connects to the database on another
      port. Sign in with a database login. A superuser and the setup
      administrator cannot sign in, and a login with CREATEROLE sees only the
      logins. Stop it with Ctrl+C.
      When: to use or try the portal locally.
  make portal-image
      Builds the image eventlog-portal:local. It holds only build/portal/
      and runs as a non-root user. Set EVENTLOG_PG_HOST, EVENTLOG_PG_PORT and
      EVENTLOG_PG_DATABASE when you start it, and EVENTLOG_PG_SSLMODE and
      EVENTLOG_PG_SSLROOTCERT for TLS to the database (on Amazon RDS:
      verify-full and the RDS root certificate). The default mode is prefer:
      TLS without checks. Only EVENTLOG_ENV=local makes disable the default. The other EVENTLOG_PORTAL_* variables are in
      config.schema.json. Put the portal behind a TLS proxy that passes the
      Host header of the browser.

PERFORMANCE
  make bench | benchmark [PROFILE=smoke|quick|capacity|history] [OUTPUT=file]
                         [ONLY=a,b] [VARIANT=check|none|no-aggregates] [PLANS_ONLY=1]
                         [RANDOM_PAGE_COST=n] [JOBS=1] [WRITERS=n[,n]]
                         [REPETITIONS=n] [EXPLAIN=1] [PROBE=name]
                         [AUTOANALYZE_OFFSET_MS=n]
                         [CPUSET=list] [CGROUP_PARENT=slice] [CPU=n] [MEMORY=GiB]
                         [BENCH_CACHE=name] [RATES=n[,n]] [HOLD=s] [WARM=s]
                         [CONTROL=n|closed[,...]] [QUEUE=n] [LIFECYCLE_ROWS=n]
                         [PILOT=1]
      Capacity run in a disposable copy of a kept database. smoke (default)
      proves the workloads run, in a few minutes. quick runs the capacity
      workloads below 10,000,000 rows once each, with 1 and 4 writers, in
      about 10 minutes (15 with new seeds): errors and large regressions
      before a merge, judged with make bench-compare. capacity is the full
      sweep, each cell three times with 1, 2 and 4 writers, about an hour.
      history runs only the queue history workloads, from 1,000 to 10,000,000
      rows. ONLY runs the named workloads of the profile, to compare designs
      quickly.
      VARIANT=none runs without the closed-connection check, and check,none
      runs both, in alternating order in each repetition. VARIANT=no-aggregates
      drops the trigger of the aggregates projection in the run database (RFC
      0055). Each measurement in the report lists the statements that took its
      server time.
      PLANS_ONLY=1 seeds each read workload of the profile and records the plan
      of each filter, after untimed reads, with no load. It skips the other
      workloads. Use it to compare plans, buffers and removed rows quickly:
      they do not depend on the load. RANDOM_PAGE_COST=n (0.1 to 100) sets
      random_page_cost in each run database, and the report records it.
      JOBS=1 runs the pg_cron jobs, such as the pacer, in each run database.
      Each measurement then restarts the server twice. Without it, no job runs.
      WRITERS (1 to 4) and REPETITIONS (1 to 3) replace the counts of the
      profile. Each measurement records the scans, the autovacuum analyses and
      the size estimates of the queue tables across its window, the commits in
      each second, and each queue statement. EXPLAIN=1 records the plan shapes
      of 1 statement in 20; its rates do not count. PROBE forces one mode:
      no-autovacuum, analyze-at-1s, force-generic-plan or force-custom-plan
      (RFC 0036, OL3). AUTOANALYZE_OFFSET_MS=n (with PROBE=no-autovacuum)
      analyzes the queue one time, n ms after the start of each window.
      The database has 0.5 CPU and 1 GiB by default. CPUSET, CGROUP_PARENT,
      CPU and MEMORY set its CPUs, slice, quota and memory, as in make
      bench-micro. The report records the limits in effect, and flags
      cpu_quota_saturated only with a quota.
      Why kept: seeding 10,000,000 rows takes minutes. Each seed is built once
      for each structure, in a Docker volume, and copied for each measurement.
      BENCH_CACHE=name (a-z, 0-9, _, . and -) gives the run its own volume,
      eventlog-bench-<hash>-<name>, so runs at the same time never share a
      database, for example BENCH_CACHE=cpu-6_14 with CPUSET=6,14.
      ONLY=prefetch-<name> compares the backpressure limits of a consumer that
      processes 4 events at the same time (RFC 0069): short-drain, slow-drain,
      mixed-drain, short-open, slow-open, mixed-open, mixed-pair and paced,
      which needs JOBS=1. They set their own writers, window and rounds.
      ONLY=append-independent or lifecycle-independent gives each writer its
      own aggregate, so WRITERS can be up to 16. RATES (events per second),
      HOLD and WARM (seconds), CONTROL and QUEUE are the open loop of RFC 0065,
      with one WRITERS value: one hold for each step of the sweep, each on a
      new copy. HOLD defaults to 2 times checkpoint_timeout, and WARM to
      autovacuum_naptime. With the committed criterion values, each RATES run
      is a measured run: it needs CPUSET, a reserved generator, a control of
      the reference type in CONTROL (101), and the CPU pairs, the database
      profile and the slice of the committed limits. LIFECYCLE_ROWS sets the
      most coordination rows that a hold reads in full (default 100,000).
      PILOT=1 runs each of the RATES in the given order on any profile, and
      only records: no criterion, no signal limit, no verdict and no lower
      bound. Use it for a profile that has no committed values.
  make bench-compare REFERENCE=file REPORT=file[,rerun] [MARGIN=25] [ALL=1]
                     [MODE=regression|profile|prefetch] [VARY=field[,field]]
      Compares a capacity report with a reference report, cell by cell: the
      same workload, variant and writer count, each side's repetitions reduced
      to their median. Flags a cell whose rate fell, or whose database CPU per
      event rose, by more than MARGIN percent; a cell with errors; a list read
      whose index or sort changed, or whose buffers rose by more than MARGIN;
      and a recovery that failed, or took twice as long and 100 ms longer. A
      plans-only report is compared with the cell with the fewest writers.
      Prints the flagged cells (ALL=1 prints every cell), the cells in one
      report only, and a ready-made rerun of the flagged workloads. With a
      rerun as the second REPORT, a margin flag stands only when both runs
      show it; errors and failed recoveries stand from either. A flag of a
      measurement, such as generator_limited, makes metrics of its cell not
      valid (SOP 0006). Such a metric gets no verdict, and its cell prints
      with NOT VALID and the reasons. Exits 1 when a cell is flagged, a rate
      or a CPU time per event is not valid, or a report is not complete.
      The reports must have the same conditions: the limits, the CPUs, the
      versions, the settings and the protocol of the run. Otherwise the
      comparison is inconclusive, with the reasons, and exits 1. A report of
      format 1 records no conditions. MODE=profile compares two profiles:
      only the conditions that VARY names can differ, each cell is printed,
      and only errors and a failed recovery are flagged, with exit 1. A
      metric that is not valid shows there too, with no change of the exit.
      MODE=prefetch applies the rules of RFC 0069, question 8, to the prefetch
      workloads of all named reports, in the order of their runs. Exits 1 when
      they give no decision.

      When: after make bench PROFILE=quick, against the last full run of main.
      Why a rerun: about one sample in twenty is more than 20 % off its cell's
      median, so a single quick run flags two or three cells by noise alone.
  make bench-micro [OUTPUT=file] [MAX_CONNECTIONS=n] [STEP=name[,name]] [SIZES=n[,n]] [CPU=n] [CELLS=DxK[,DxK]] [BUDGET=minutes] [CPUSET=list] [CGROUP_PARENT=slice] [MEMORY=GiB] [NEIGHBOR=list] [SESSIONS=name[,name]]
      Measures one step of the write path in isolation, inside a disposable
      database. The designs alternate in short rounds in one session. Steps:
        validation     the validator cache against find_function on every
                       call, the connection cache against a lookup on every
                       append, and the body check
        closed-check   two designs of the closed-connection check, alone and
                       in a publication
        group-indexes  the queue lifecycle with and without the group
                       indexes of RFC 0033
        live-waiting   the live waiting query against its earlier form
                       (RFC 0035, audit A1)
        pace-window    the pace row against a count over a queue index, at
                       paces of 10, 100 and 1000 (RFC 0035)
        batch          the batch entry points against single calls, and the
                       shared checks against the inline checks (RFC 0052)
        registration   one contract and one subscription registered against
                       100, 10,000 and 100,000 existing ones, in a server of
                       its own (RFC 0038, audit B3); alone, the main server
                       does not start
        recovery-notify
                       the notification without the attempt number against
                       the notification after its lookup (RFC 0057)
        recovery       the closure of a connection with 1, 10 and 100
                       confirmed events: the dead letters of ACK_RECOVERY
                       against the recoveries of DLQ_RECOVERY (RFC 0057)
        roots          the variants of the roots projection: the write cost
                       of each append, the wait that a new partition causes,
                       and the reads at 1 and 10 million events (RFC 0055)
        aggregates     variant E of the roots projection as built: the
                       trigger cost of each append, alone and in a batch of
                       100, and the reads at 1 and 10 million events
                       (RFC 0055)
        dead-letter-sort
                       the read of the dead letters by each sort column,
                       for the open and the handled list, at 1 and 10
                       million events (RFC 0053)
        idempotent     the cost of an idempotent event: a hit, a miss on a
                       new root and a miss on a root of 15 events, against
                       an append that is not idempotent (RFC 0057)
        watcher        the connection watcher: the idle scan against a
                       lookup for each consumer at 10, 100 and 1000
                       consumers, the cleanup of the run log, and a whole
                       idle run (RFC 0057)
        idempotent-lookup
                       the lookup of the root again, in a balanced order: a
                       whole idempotent append through the projection, an
                       index and a table, the probe alone, and the write of
                       the index (RFC 0057, run d)
        watcher-idle   the idle scan at 10 and 100 consumers again, in a
                       balanced order, and the CPU share of the job at 1 and
                       2 seconds, at 100 and 1000 consumers (RFC 0057, run d)
        schedule-skip  the skip of a schedule run of an idempotent event: the
                       lock and the read of the root before the append (review
                       W1) against the flag of the due append, for a hit and a
                       miss (RFC 0057, review W2)
        watcher-lock   a whole idle run of the connection watcher with the
                       blocks that release its session lock after an error,
                       against the run before them (RFC 0057, review W2)
        watcher-loop   the connection watcher as a loop that the job starts
                       each minute, against one run for each round: the CPU
                       share at 1 and 2 seconds, at 100 and 1000 consumers,
                       and the delay after a crash (RFC 0057, run e)
        watcher-setting
                       an idle round of the connection watcher that reads
                       its interval from the settings, against the interval
                       as a constant (RFC 0058)
        setting-read   the body limit on the hot path, in one append and a
                       batch of 100: a constant, a lookup, a session cache
                       with a version check, and current_setting (RFC 0058)
        setting-cache  the read of a session cache with a version check, a
                       check each second and no check, and whether each sees
                       a change of another session in its next call (RFC 0058)
        job-interval   the CPU share of a job at 10 seconds by cron.alter_job,
                       against a fixed 1 second job that skips its runs
                       (RFC 0058)
        setting-retry  the conflict handler of the write retry with the pause
                       as a constant against a lookup (RFC 0058)
        attempt-checkpoint
                       the checkpoint of option E2: a queue item with an
                       appended and with a projected checkpoint, against no
                       checkpoint and one confirmation (RFC 0057, question 5)
        backpressure-limits
                       the lifecycle of a queued event through the entry
                       points: before the limits, with the lineage in a group
                       with no limits, and with all limits and 100 ongoing
                       events (RFC 0069)
        backpressure-cost
                       the same lifecycle in a group with all limits: the
                       first build, the same with one part of its cost less,
                       the lineage and stored counters (RFC 0069). SIZES gives
                       the ongoing events (default 100, at most 998); only
                       with STEP
        due-drain      the drain of a due backlog after downtime: the step
                       alone, with the pacer paused, for D due rows and k
                       free consumers (RFC 0035); only with STEP
        due-drain-pacer
                       the same drain by the pacer job, with a consumer
                       session (RFC 0035); only with STEP
        due-read       the due read before RFC 0062 (old) against the read in
                       the order of the due times (new), in the drain of
                       due-drain (RFC 0062); only with STEP
        due-read-vacuum
                       due-read with autovacuum on for consumer_queues
                       (RFC 0062, diagnostic); only with STEP
        plv8-threads   the threads and the memory of a plv8 connection, at
                       1, 10 and 100 connections (RFC 0068); only with STEP,
                       and with MAX_CONNECTIONS=130 or more
        plv8-memory    the growth of the memory of a real writer and a real
                       consumer session through the SDK, and the cost and the
                       correctness of the options that limit it (RFC 0072);
                       only with STEP
        idle-commit    the first commit after an idle span of 250 ms against
                       the tenth commit of a steady sequence, in 200 rounds
                       (item 17, RFC 0061, a one-time probe); only with STEP,
                       and with CPUSET
        idle-commit-4  4 writers after a held lock of 250 ms against the
                       tenth commit of a steady sequence of the 4, in 100
                       rounds (item 17, RFC 0061, a one-time probe); only
                       with STEP, and with CPUSET
        dead-letter-history
                       the handled dead letters of all groups in the order of
                       the time: the built read against two indexes and a
                       merge of the groups, with ties at the page cut
                       (RFC 0053, stage 1); only with STEP, and alone
        handled-index-cost
                       the write cost of an index for the handled dead
                       letters of all groups: a queued event that ends
                       finalized, dead-lettered or handled, with no index
                       and with two indexes (RFC 0053, S10); only with STEP
        pace-read      the admin read of the paces: the peak from the log
                       events, against the earlier read of the queue rows
                       and against statistics_read_events, on a log of 14
                       days (RFC 0069); only with STEP
        idempotent-probe-plan
                       the plan of the idempotent probe: the default plan cache
                       against a forced generic plan and a statement form with
                       a small estimate, at 0, 100, 500 and 1000 other
                       aggregates (RFC 0057); only with STEP
      STEP runs only the named steps; an unknown name fails and lists the
      valid ones. Without STEP, all steps take about 8.2 hours on reserved
      CPUs (CPUSET=4,12, no CPU quota). Runtime of each step alone, in minutes
      (RFC 0070, 2026-12-22): validation 0.6, closed-check 1.4, group-indexes
      11.5, live-waiting 3.1, pace-window 6, batch 21, recovery-notify 0.8,
      recovery 21, idempotent 3.7, registration 2.6, roots 31, aggregates
      6.7, watcher 3.6, idempotent-lookup 29, watcher-idle 20, schedule-skip
      4.6, watcher-lock 2.6, watcher-xact 0.8, watcher-loop 101,
      watcher-setting 2.4, setting-read 5.4, setting-cache 4.1, job-interval
      14, setting-retry 1.6, attempt-checkpoint 9.2, dead-letter-sort 57 with
      SIZES=1 and 129 with SIZES=10. backpressure-limits has no such time yet
      (RFC 0069).
      The on-demand steps: due-drain about 70 and due-drain-pacer about 70
      (reserved CPUs, no CPU quota; due-drain about 300 to 360 at 0.5 CPU),
      and due-read about 40 (reserved CPUs, no CPU quota). idle-commit about
      1.1 and idle-commit-4 about 0.7 (reserved CPUs, no CPU quota).
      dead-letter-history 57 with SIZES=1 and 69 to 77 with SIZES=10
      (CPUSET=4-6, RFC 0053). handled-index-cost about 25 (an estimate).
      MAX_CONNECTIONS sets the server setting, because the closed-connection
      check reads every backend slot. SIZES sets the numbers of consumers of
      watcher-loop (default 100,1000): integers from 1 to 1000, run in
      ascending order. SIZES=0 runs only its crash delay. For dead-letter-sort,
      SIZES sets the log sizes in millions of events (default 1,10): integers
      from 1 to 10. pace-read and dead-letter-history take one such size
      (default 10). For idempotent-probe-plan, SIZES sets the numbers of other aggregates after
      0 (default 100,500,1000), and SIZES=0 runs only 0. For
      plv8-memory, SIZES sets the operations of each session in thousands
      (default 200): one integer from 1 to 1000. For instrument-idle and
      instrument-busy, SIZES sets the measured rows of a pilot with no
      neighbor: one multiple of 6 (RFC 0072). SESSIONS runs only the
      named sessions of plv8-memory, with no cost and no probes.
      CPU sets the CPU quota of the database (default 0.5, from 0.1 to 8).
      With a quota other than 0.5, pace-window runs its designs in a balanced
      order (RFC 0035, B1).
      CPUSET gives the database those CPUs (for example 4-6) and no CPU
      quota, unless CPU is also set. CGROUP_PARENT puts the database
      container in that systemd slice (for example bench.slice). The run
      fails when the CPU list in effect is different (RFC 0061). MEMORY sets
      the memory limit of the database in GiB (default 1, 0.25 to 64). The
      report gives the memory facts of the run; a new OOM kill fails it.

      CELLS gives the cells of the due-drain and due-read steps as <D>x<k>
      (D due rows from 1 to 1,000,000, k consumers from 1 to 200). A cell
      of the table of RFC 0035 (RFC 0062 for due-read) keeps its repeats and
      cap. Another cell runs once, with a cap of 30 minutes (in due-read,
      old once, then new once). Without CELLS, the whole table runs: about
      70 minutes for due-drain on reserved CPUs with no CPU quota, and about
      5 to 6 hours at 0.5 CPU, so run it in parts with CELLS (RFC 0035).
      BUDGET sets the time of the due-drain and due-read steps in minutes,
      from their start. When it is used up, the steps stop their cells, run
      the drift check, and write the report. After each repeat, the report
      so far is in OUTPUT, with status "partial". In instrument-idle and
      instrument-busy, BUDGET stops the step after the row in progress.
      NEIGHBOR gives the CPUs of a synthetic neighbor of instrument-idle and
      instrument-busy: a second database with load, for the pilot of
      RFC 0072, for example NEIGHBOR=6,14 with CPUSET=7,15.
      When: to compare designs of one step. Run one step alone, when no other
      load runs on the machine.
      Why: whole-write benchmarks include insert, commit and transport, and
      load from other sessions moves them more than a small step changes.
  make bench-latency [OUTPUT=file] [BASELINE=file] [CLASS=reference] [CPUSET=list] [CGROUP_PARENT=slice] [CPU=n] [MEMORY=GiB]
      Compares whole writes in paired 3-second windows, in a disposable
      server: the cached validator against find_function on every append,
      then Ajv against Avro (event-latency.feature and
      schema-validation-latency.feature). Each measurement runs on a new copy
      of a template database. BASELINE is an earlier report, read only, as
      the historical Ajv results. About 12 minutes. CPUSET, CGROUP_PARENT,
      CPU and MEMORY set the database container, as in make bench. The report
      gives its class, reference or upper bound, from its evidence.
      CLASS=reference refuses the start when another QA run uses the host,
      and fails when the evidence does not give a reference (SOP 0019).

      When: to compare validation designs, when no other load runs on the
      machine.
      Why: the microbenchmark measures the step alone; this target measures
      whole writes with 1, 2 and 4 writers and a held aggregate lock.
  make bench-clean [ALL=1] [BENCH_VOLUMES=prefix] [EXACT=1]
      Deletes the kept benchmark databases of other structures (the
      eventlog-bench-* volumes, or the volumes whose names start with
      BENCH_VOLUMES, which must not be empty). The volume of the current
      structure stays, with each BENCH_CACHE suffix, because the next run uses
      it. ALL=1 deletes those too. Docker does not delete a volume in use.
      BENCH_VOLUMES is a prefix, so eventlog-bench-<hash> also matches
      eventlog-bench-<hash>-<cache>. EXACT=1 deletes only the volume with the
      name BENCH_VOLUMES. The target stops when the current volume is not known.
      When: a comparison is done, or the disk is full. Each structure that
      was measured has its own volume, and a 10,000,000-row seed takes about 6 GB.

CLEANUP
  make clean | mostlyclean
      Removes build/ and dist/. Safe at any time; the next target rebuilds it.
  make distclean | cleandir | realclean
      Also removes node_modules/. Use when dependencies seem broken.

USE CASES
  First day on a new machine
      You have a fresh checkout and Docker. Run make depend to get the exact
      dependencies, then make images, since every check runs inside them and
      the first build takes a while. Finish with make check: when it passes,
      your machine produces the same results as CI.

  Changing a stored procedure
      You edit a file in sql/. Run make format so the layout rules are
      satisfied, then make lint for a fast verdict on style and static rules.
      When that is clean, make check-integration proves the behavior in a
      fresh database. Before committing, run make check, the full gate. Your
      own database is untouched throughout.

  Trying the change by hand
      You want to call the new procedure yourself. Your running database still
      has the old SQL, because initialization only runs on an empty volume, so
      run make reset (this deletes local data), then make psql. If reset fails,
      make logs shows why. make down stops it again and keeps the data.

  Measuring performance
      Start with make bench for a smoke run that proves the workload works.
      Before a merge, run make bench PROFILE=quick OUTPUT=<file>, then
      make bench-compare REFERENCE=<last full run of main> REPORT=<file>.
      Rerun the flagged workloads once with the line it prints, and compare
      again with both reports. A cell still flagged gets an A/B with
      PROFILE=capacity ONLY=<workloads>. For real numbers, run
      make bench PROFILE=capacity OUTPUT=.agents/benchmarks/capacity/<name>.json
      and compare reports.
      To compare only the plans of the list reads, add PLANS_ONLY=1: it applies
      no load, so it is quick.

  Changing how a consumer gets its work back
      You change the closure, a recovery mode, the connection watcher or the
      consumer part of src/sdk. Run make check-sdk for the calls, then
      make chaos: it kills real consumer processes and shows, for each mode,
      which work is finalized, which is a dead letter, and which task ran two
      times. Before a merge, run it larger, for example
      make chaos EVENTS=400 KILLS=40. A failure prints the events with a
      wrong outcome, and both seeds. Repeat it with the same SEED, EVENTS and
      KILLS. The same SEED, EVENTS and KILLS give the same plan of kills
      (progress and method) and the same seeds for the consumers that start
      first. The timing of the processes can still change the victims, the
      seeds of new consumers and the run.

  Adding or removing a dependency
      Follow SOP 0012 first: fewer dependencies is better, unless a package is
      clearly the best tool. Edit package.json, then run make depend-update to
      rewrite the lock file, make depend to install from it, and make check to
      prove the build and QA still work. After a removal, run make distclean
      before make depend: a stale node_modules can hide a missing package.

  Something behaves strangely after pulling changes
      Run make distclean to remove build output and dependencies, then
      make depend and make check. If images changed, run make images first.
endef
export HELP

help:
	@printf '%s\n' "$$HELP"
