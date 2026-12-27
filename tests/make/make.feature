Feature: The plan of each make target
  As the developer of the project
  I want each make target and each variable to send the correct commands
  So that a wrong variable name or a lost target shows in make check, not when a person runs it

  make check-make runs these scenarios (RFC 0059, layer 1). make -n prints the commands of a
  target and of its prerequisites, and runs none of them. Thus these scenarios need no Docker
  and no database. The steps read the targets, the .PHONY list, the variables and the help text
  from the Makefile itself, so a new target or variable must have its help entry and a row in
  the tables below. The steps remove the variables of the Makefile from the environment, so
  only the variables of a row count.

  Scenario: Each target is in .PHONY, in the help, and has a rule
    Then each target in .PHONY has a rule, and each rule is in .PHONY
    And each target in .PHONY has a help entry, except:
      | target | reason                                       |
      | help   | make help prints the help, and has no entry  |
      | sql    | a name after make format or make format-check |
      | js     | a name after make format or make format-check |
      | md     | a name after make format or make format-check |
    And each help entry names a rule

  Scenario: An alias sends the same commands as its target
    Then each alias of the help has its target as its only prerequisite, and no commands
    And make -n of each alias prints the same commands as make -n of its target
    And make -n with no target prints the same commands as make -n all

  Scenario: A dry run runs no command
    Then no line of the Makefile runs in a dry run, except:
      | line | reason |

  Scenario: No recipe runs node or npx directly
    Then no recipe line starts node or npx, because package.json names each Node.js command (SOP 0007)

  Scenario: Each variable reaches its command
    When make -n runs each target with the variables of a row:
      | target            | variables                               | expected                                     |
      | check-integration | ONLY=pacer                              | npm run qa:integration -- --only pacer       |
      | check             | ONLY=pacer                              | npm run qa:integration -- --only pacer       |
      | bench             | PROFILE=quick                           | npm run qa:capacity -- --profile quick       |
      | bench             | OUTPUT=out.json                         | --output out.json                            |
      | bench             | ONLY=a,b                                | --only a,b                                   |
      | bench             | VARIANT=check,none                      | --variant check,none                         |
      | bench             | PLANS_ONLY=1                            | --plans-only                                 |
      | bench             | RANDOM_PAGE_COST=1.1                    | --random-page-cost 1.1                       |
      | bench             | JOBS=1                                  | --jobs                                       |
      | bench             | WRITERS=1                               | --writers 1                                  |
      | bench             | REPETITIONS=3                           | --repetitions 3                              |
      | bench             | EXPLAIN=1                               | --explain                                    |
      | bench             | PROBE=no-autovacuum                     | --probe no-autovacuum                        |
      | bench             | AUTOANALYZE_OFFSET_MS=500               | --autoanalyze-offset-ms 500                  |
      | bench             | CPUSET=4,12                             | --cpuset 4,12                                |
      | bench             | CGROUP_PARENT=bench.slice               | --cgroup-parent bench.slice                  |
      | bench             | CPU=2                                   | --cpu 2                                      |
      | bench             | MEMORY=4                                | --memory 4                                   |
      | bench             | BENCH_CACHE=cpu-6_14                    | --cache cpu-6_14                             |
      | bench             | RATES=50,100                            | --rates 50,100                               |
      | bench             | HOLD=600                                | --hold-seconds 600                           |
      | bench             | WARM=60                                 | --warm-seconds 60                            |
      | bench             | CONTROL=25,closed                       | --control 25,closed                          |
      | bench             | QUEUE=100                               | --queue 100                                  |
      | bench             | LIFECYCLE_ROWS=600000                   | --lifecycle-rows 600000                      |
      | bench             | PILOT=1                                 | --pilot                                      |
      | bench-compare     | REFERENCE=a.json REPORT=b.json          | --reference a.json --report b.json           |
      | bench-compare     | REFERENCE=a.json REPORT=b.json MARGIN=9 | --margin 9                                   |
      | bench-compare     | REFERENCE=a.json REPORT=b.json ALL=1    | --all                                        |
      | bench-compare     | REFERENCE=a.json REPORT=b.json MODE=profile | --mode profile                           |
      | bench-compare     | REFERENCE=a.json REPORT=b.json VARY=cores | --vary cores                               |
      | images-qa         | QA_POSTGRES_IMAGE=eventlog-qa-postgres:abc | docker build --target qa -t eventlog-qa-postgres:abc . |
      | images-hint-plan  | HINT_PLAN_VERSION=1.8.1                 | --build-arg HINT_PLAN_VERSION=1.8.1 -t eventlog-qa-hint-plan:1.8.1 . |
      | images-hint-plan  | QA_POSTGRES_IMAGE=eventlog-qa-postgres:abc | --build-arg BASE=eventlog-qa-postgres:abc |
      | check-hint-plan   | HINT_PLAN_VERSION=1.8.1                 | npm run qa:hint-plan -- eventlog-qa-hint-plan:1.8.1 1.8.1 |
      | bench-micro       | OUTPUT=out.json                         | npm run qa:microbench -- out.json            |
      | bench-micro       | MAX_CONNECTIONS=200                     | --max-connections 200                        |
      | bench-micro       | STEP=validation                         | --step validation                            |
      | bench-micro       | SIZES=0,100                             | --sizes 0,100                                |
      | bench-micro       | CPU=2                                   | --cpu 2                                      |
      | bench-micro       | CELLS=1000x1,10000x10                   | --cells 1000x1,10000x10                      |
      | bench-micro       | BUDGET=60                               | --budget 60                                  |
      | bench-micro       | NEIGHBOR=6,14                           | --neighbor 6,14                              |
      | bench-micro       | SESSIONS=writer,consumer                | --sessions writer,consumer                   |
      | bench-micro       | CPUSET=4-6                              | --cpuset 4-6                                 |
      | bench-micro       | CGROUP_PARENT=bench.slice               | --cgroup-parent bench.slice                  |
      | bench-micro       | MEMORY=4                                | --memory 4                                   |
      | bench-latency     | OUTPUT=out.json                         | npm run qa:latency -- --output out.json      |
      | bench-latency     | BASELINE=base.json                      | --baseline base.json                         |
      | bench-latency     | CLASS=reference                         | --class reference                            |
      | bench-latency     | CPUSET=4,12                             | --cpuset 4,12                                |
      | bench-latency     | CGROUP_PARENT=bench.slice               | --cgroup-parent bench.slice                  |
      | bench-latency     | CPU=2                                   | --cpu 2                                      |
      | bench-latency     | MEMORY=4                                | --memory 4                                   |
      | chaos             | EVENTS=400                              | CHAOS_EVENTS=400 npm run test:chaos          |
      | chaos             | KILLS=40                                | CHAOS_KILLS=40 npm run test:chaos            |
      | chaos             | SEED=7                                  | CHAOS_SEED=7 npm run test:chaos              |
      | bench-clean       | ALL=1                                   | [ "1" = 1 ]                                  |
      | bench-clean       | BENCH_VOLUMES=qa-make-bench-            | docker volume ls -q --filter name=qa-make-bench- |
      | bench-clean       | EXACT=1                                 | [ "1" = 1 ] && [ "$volume" != "eventlog-bench-" ] |
      | all               | ENV=staging                             | EVENTLOG_ENV=staging npm run build           |
      | all               | EVENTLOG_ENV=staging                    | EVENTLOG_ENV=staging npm run build           |
      | config            | ENV=staging                             | npm run --silent config -- apply --env staging |
      | config-init       | ENV=staging                             | npm run --silent config -- init --env staging  |
      | upgrade           | ENV=staging                             | npm run --silent config -- upgrade --env staging |
      | up                | ENV=staging                             | EVENTLOG_ENV=staging npm run --silent config -- env |
      | psql              | ENV=staging                             | EVENTLOG_ENV=staging npm run --silent config -- env |
      | portal-up         | ENV=staging                             | EVENTLOG_ENV=staging EVENTLOG_PORTAL_HOST=127.0.0.1 |
      | check             | ENV=staging                             | EVENTLOG_ENV=defaults npm run build          |
    Then each command has the value of its variable
    And each variable that the Makefile reads has a row in the table

  Scenario: A target without its variable sends no empty option
    When make -n runs each target with the variables of a row, and the text must be absent:
      | target        | variables                      | absent             |
      | check         |                                | --only             |
      | bench         |                                | --output           |
      | bench         |                                | --only             |
      | bench         |                                | --variant          |
      | bench         |                                | --plans-only       |
      | bench         | PLANS_ONLY=0                   | --plans-only       |
      | bench         |                                | --random-page-cost |
      | bench         |                                | --jobs             |
      | bench         | JOBS=0                         | --jobs             |
      | bench         |                                | --writers          |
      | bench         |                                | --repetitions      |
      | bench         |                                | --explain          |
      | bench         | EXPLAIN=0                      | --explain          |
      | bench         |                                | --probe            |
      | bench         |                                | --autoanalyze-offset-ms |
      | bench         |                                | --cpuset           |
      | bench         |                                | --cgroup-parent    |
      | bench         |                                | --cpu              |
      | bench         |                                | --memory           |
      | bench         |                                | --cache            |
      | bench         |                                | --rates            |
      | bench         |                                | --hold-seconds     |
      | bench         |                                | --warm-seconds     |
      | bench         |                                | --control          |
      | bench         |                                | --queue            |
      | bench-compare | REFERENCE=a.json REPORT=b.json | --margin           |
      | bench-compare | REFERENCE=a.json REPORT=b.json | --all              |
      | bench-compare | REFERENCE=a.json REPORT=b.json | --mode             |
      | bench-compare | REFERENCE=a.json REPORT=b.json | --vary             |
      | bench-micro   |                                | --max-connections  |
      | bench-micro   |                                | --step             |
      | bench-micro   |                                | --sizes            |
      | bench-micro   |                                | --sessions         |
      | bench-micro   |                                | --cpu              |
      | bench-micro   |                                | --cells            |
      | bench-micro   |                                | --budget           |
      | bench-micro   |                                | --cpuset           |
      | bench-micro   |                                | --cgroup-parent    |
      | bench-micro   |                                | --memory           |
      | bench-latency |                                | --output           |
      | bench-latency |                                | --baseline         |
      | bench-latency |                                | --class            |
      | bench-latency |                                | --cpuset           |
      | bench-latency |                                | --cgroup-parent    |
      | bench-latency |                                | --cpu              |
      | bench-latency |                                | --memory           |
      | chaos         |                                | CHAOS_EVENTS       |
      | chaos         |                                | CHAOS_KILLS        |
      | chaos         |                                | CHAOS_SEED         |
    Then no command has the absent text

  Scenario: The defaults of the variables stay as they were
    When make -n runs each target with the variables of a row:
      | target      | variables | expected                                                  |
      | bench       |           | npm run qa:capacity -- --profile smoke                    |
      | all         |           | EVENTLOG_ENV=local npm run build                          |
      | config      |           | npm run --silent config -- apply --env local              |
      | upgrade     |           | npm run --silent config -- upgrade --env local            |
      | qa-build    |           | EVENTLOG_ENV=defaults npm run build                       |
      | portal-up   |           | EVENTLOG_ENV=local EVENTLOG_PORTAL_HOST=127.0.0.1 EVENTLOG_PORTAL_INSECURE_COOKIE=true npm run portal:start |
      | bench-clean |           | docker volume ls -q --filter name=eventlog-bench-         |
      | bench-clean |           | [ "" = 1 ]                                                |
      | bench-clean |           | if [ -z "$keep" ]; then                                   |
    Then each command has the value of its variable

  Scenario: An exported ENV of the shell does not select the environment of the settings
    When make -n runs "all" with the shell variable ENV "staging"
    Then the plan has "EVENTLOG_ENV=local npm run build"

  Scenario: bench-compare needs its two reports
    When make -n runs "bench-compare" with no REFERENCE
    Then make stops with the error "REFERENCE=<report file> is required"
    When make -n runs "bench-compare" with REFERENCE "a.json" and no REPORT
    Then make stops with the error "REPORT=<report file>[,<rerun file>] is required"

  Scenario: bench-clean refuses an empty prefix, and deletes only names that start with it
    When make -n runs "bench-clean" with an empty BENCH_VOLUMES
    Then make stops with the error "BENCH_VOLUMES must not be empty"
    When make -n runs each target with the variables of a row:
      | target      | variables                    | expected                              |
      | bench-clean | BENCH_VOLUMES=qa-make-bench- | case "$volume" in "qa-make-bench-"*) ;; |
      | bench-clean | BENCH_VOLUMES=qa-*           | case "$volume" in "qa-*"*) ;;          |
    Then each command has the value of its variable

  Scenario: The prerequisites come before the commands of a target
    Then make -n of each target prints the first command before the second:
      | target            | first                    | second                  |
      | check             | npm run qa:selftest      | npm run test:make:types |
      | check             | npm run test:make        | npm run qa:static       |
      | check             | npm run qa:static        | npm run qa:integration  |
      | check             | npm run qa:integration   | npm run test:sdk:types  |
      | check             | npm run test:sdk:types   | npm run test:sdk        |
      | check             | npm run test:sdk         | npm run test:config:types |
      | check-config      | npm run build            | npm run test:config:types |
      | check-config      | npm run test:config:types | npm run test:config    |
      | images            | docker compose build     | EVENTLOG_ENV=defaults npm run build |
      | images            | EVENTLOG_ENV=defaults npm run build | docker build --target qa |
      | lint              | npm run build            | npm run qa:static       |
      | lint              | npm run sdk:build        | npm run qa:static       |
      | check-integration | npm run build            | npm run qa:integration  |
      | check-sdk         | npm run build            | npm run test:sdk        |
      | chaos             | npm run sdk:build        | npm run test:chaos      |
      | chaos             | npm run test:chaos:types | npm run test:chaos      |
      | check-portal      | npm run portal:web       | npm run test:portal     |
      | check-deep        | npm run test:sdk         | npm run test:portal     |
      | check-deep        | npm run test:chaos       | npm run test:make:deep  |
      | check-make-deep   | npm run test:make:types  | npm run test:make:deep  |
      | images            | npm run build            | docker compose build    |
      | up                | npm run build            | docker compose up       |
      | reset             | docker compose down -v   | docker compose up       |
      | portal-up         | npm run portal:web       | npm run portal:start    |
      | bench             | npm run build            | npm run qa:capacity     |
      | bench-micro       | npm run build            | npm run qa:microbench   |
      | bench-latency     | npm run build            | npm run qa:latency      |
