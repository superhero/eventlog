Feature: The make targets that start containers
  As the developer of the project
  I want the targets of the local database, the portal and the benchmarks to work
  So that a change to the Makefile or to compose.yaml does not break them unseen

  make check-make-deep runs these scenarios, and make check-deep runs that target (RFC 0059,
  layer 2). Each scenario uses its own Docker Compose project (COMPOSE_PROJECT_NAME
  qa-make-<random>) and its own free port (EVENTLOG_PG_PORT). The settings come from the
  environment qa-make, which has no config file, and from the variables of the test only, so a
  config of the developer does not apply (RFC 0058). Thus its database has its own container
  and volume, and the database of make up stays as it is. The After hook removes the
  containers, the volumes and the files of the scenario, also after a failure. The scenarios
  need the image from make images, and the QA images for the benchmarks. Run them when no other
  load runs on the machine.

  Scenario: The database targets work in the project of the test
    Given the image of make up exists
    When make up starts the database of the test project
    Then make psql runs "SELECT 'make-psql-ok';" and prints "make-psql-ok"
    And make logs prints "database system is ready to accept connections"
    When make psql creates the table "make_reset_marker"
    And make reset makes the database again
    Then make psql finds no table "make_reset_marker"
    When make down stops the database
    Then the test project has no container

  Scenario: The portal starts against the database of the test project
    Given the image of make up exists
    And make up starts the database of the test project
    When make portal-up starts the portal on a free port
    Then the portal answers with its page
    And the portal refuses a wrong password with 401, so it reaches the database of the test project
    When make down stops the database
    Then the portal answers 503 to the same sign-in, because the database is stopped

  Scenario: bench-clean deletes only the volumes of its prefix
    Given the volumes "bench-a" and "bench-b" of the test exist, and the volume "other" of the test
    And a volume of the test whose name contains the prefix, but does not start with it
    When make bench-clean runs with the prefix of the bench volumes of the test
    Then the volumes "bench-a" and "bench-b" of the test are deleted, and the volume "other" stays
    And the volume that only contains the prefix stays

  Scenario: bench-clean with EXACT=1 deletes only the volume with the name of the prefix
    Given the volumes "bench-d" and "bench-d-cpu-4_12" of the test exist, and the volume "other" of the test
    When make bench-clean runs with EXACT=1 and the name "bench-d" of the test
    Then the volume "bench-d" of the test is deleted, and the volumes "bench-d-cpu-4_12" and "other" stay

  Scenario: bench-clean keeps the volumes of the current structure, unless ALL=1
    Given a volume of the test with the name of the current bench volume and a suffix
    When make bench-clean runs with the prefix of that volume
    Then that volume stays
    When make bench-clean runs with the prefix of that volume and ALL=1
    Then that volume is deleted

  Scenario: Short benchmark runs write their reports
    When make bench-micro runs the step "validation" into a report of the test
    Then the report of bench-micro has the step "validation"
    When make bench runs the profile "smoke" into a report of the test
    Then make bench-compare compares that report with itself, with no error
