Feature: The config commands
  As an operator of the event database
  I want ./config, make config and the wizard to apply and write the settings as RFC 0058 says
  So that a setting has the value of the correct source in each environment

  The commands run as processes, from a temporary root that holds the config files of the
  scenario. Each process gets the variables of the scenario only: the EVENTLOG_ variables of
  the machine are removed, so the config of the developer does not change a result (RFC 0059).
  The variables of a calling make (ENV, MAKEFLAGS, MFLAGS and MAKELEVEL) are removed too.
  The scenarios that show the plan of a make target use make -n, so they run no command.
  The scenarios of apply use one disposable database, as the SDK tests do. The configurator
  login has only writer_setting, and the writer login has only writer_log. After a scenario of
  apply, the configurator applies the defaults again, so the next scenario starts from them.

  Scenario: ./config runs make config for the local environment
    When the operator runs "./config" as a plan
    Then the plan runs "npm run --silent config -- apply --env local"

  Scenario Outline: ./config gives the environment to make config
    When the operator runs "<command>" as a plan
    Then the plan runs "npm run --silent config -- apply --env staging"

    Examples:
      | command                   |
      | ./config --env=staging    |
      | ./config --env staging    |
      | make config ENV=staging   |

  Scenario: make does not use an exported ENV, which names the start file of sh
    Given the variable "ENV" is "/home/qa/.shrc"
    When the operator runs "./config" as a plan
    Then the plan runs "npm run --silent config -- apply --env local"
    When the operator runs "make up" as a plan
    Then the plan runs "EVENTLOG_ENV=local npm run build"

  Scenario: ./config init runs the wizard of make config-init
    When the operator runs "./config init --env=qa" as a plan
    Then the plan runs "npm run --silent config -- init --env qa"

  Scenario: ./config refuses an unknown argument
    When the operator runs "./config --force"
    Then the command fails with a message that contains "unknown argument --force"

  Scenario: The QA build reads only the defaults
    When the operator runs "make check ENV=staging" as a plan
    Then the plan runs "EVENTLOG_ENV=defaults npm run build"
    And the plan does not run "EVENTLOG_ENV=staging npm run build"

  Scenario: make up builds with the environment
    When the operator runs "make up ENV=staging" as a plan
    Then the plan runs "EVENTLOG_ENV=staging npm run build"

  Scenario: get prints the value of the first source that has it
    When the operator runs "config get index_builder.interval_seconds"
    Then the command prints "10"
    Given the file "config.qa.json" sets "index_builder.interval_seconds" to 50
    When the operator runs "config get index_builder.interval_seconds --env qa"
    Then the command prints "50"
    Given the variable "EVENTLOG_INDEX_BUILDER_INTERVAL_SECONDS" is "45"
    When the operator runs "config get index_builder.interval_seconds --env qa"
    Then the command prints "45"

  Scenario: The named environment local has no TLS to the database, unless the file or a variable sets it
    When the operator runs "config get pg.sslmode --env local"
    Then the command prints "disable"
    When the operator runs "config get pg.sslmode"
    Then the command prints "prefer"
    When the operator runs "config get pg.sslmode --env qa"
    Then the command prints "prefer"
    Given the file "config.local.json" sets "pg.sslmode" to the text "require"
    When the operator runs "config get pg.sslmode --env local"
    Then the command prints "require"
    Given the variable "EVENTLOG_PG_SSLMODE" is "verify-full"
    When the operator runs "config get pg.sslmode --env local"
    Then the command prints "verify-full"

  Scenario: A config file that is not valid shows only its line, not its text
    Given the file "config.qa.json" holds the text "{ \"runtime\": { \"pg\": { \"password\": \"qa-secret-in-file\", } } }"
    When the operator runs "config get pg.port --env qa"
    Then the command fails with a message that contains "config.qa.json: line 1 is not valid JSON"
    And the command does not print "qa-secret-in-file"

  Scenario: A YAML file with a tag that the loader does not know prints no warning with its text
    Given the file "config.qa.yaml" holds:
      """
      runtime:
        pg:
          password: !vault qa-secret-tagged
      """
    When the operator runs "config get pg.port --env qa"
    Then the command succeeds
    And the command does not print "qa-secret-tagged"

  Scenario: A config file of the old layout is refused, with the new place of each key
    Given the file "config.qa.json" holds the text "{ \"index_builder\": { \"interval_seconds\": 50 }, \"pg\": { \"password\": \"qa-secret-old\" } }"
    When the operator runs "config get index_builder.interval_seconds --env qa"
    Then the command fails with a message that contains "Move index_builder.interval_seconds to runtime.index_builder.interval_seconds, pg.password to runtime.pg.password"
    And the command does not print "qa-secret-old"

  Scenario: get refuses a key that is not in the schema
    When the operator runs "config get pacer.speed"
    Then the command fails with a message that contains "pacer.speed is not a key of config.schema.json"

  Scenario: A pg.url with an ssl parameter is refused, so pg.sslmode alone sets TLS
    Given the variable "EVENTLOG_PG_URL" is "postgres://qa:qa-secret-url@db.example/eventlog?sslmode=disable"
    When the operator runs "config env"
    Then the command fails with a message that contains "pg.url can give only user and password in its query"
    And the command does not print "qa-secret-url"

  Scenario: A pg.url in the @/ form with the host in a query parameter is refused
    Given the variable "EVENTLOG_PG_URL" is "postgres://login:qa-at-slash@/eventlog?host=db.example&sslmode=disable"
    When the operator runs "config env"
    Then the command fails with a message that contains "pg.url can give only user and password in its query"
    And the command does not print "qa-at-slash"

  Scenario: A pg.url with no port connects to 5432, whatever PGPORT says
    Given the variable "PGPORT" is "5433"
    And the variable "EVENTLOG_PG_URL" is "postgres://qa:qa-secret-port@db.example/eventlog"
    When make config resolves its connection for the environment "qa"
    Then the connection goes to the host "db.example", port 5432 and database "eventlog"

  Scenario: A pg.url query can give only user and password
    Given the variable "EVENTLOG_PG_URL" is "postgres://db.example/eventlog?user=qa&password=qa-secret-query&options=-c%20search_path%3Dx&application_name=y"
    When the operator runs "config env"
    Then the command fails with a message that contains "pg.url can give only user and password in its query"
    And the command does not print "qa-secret-query"

  Scenario: A pg.url accepts an @ in the password query parameter
    Given the variable "EVENTLOG_PG_URL" is "postgres://db.example/eventlog?user=qa&password=qa-secret@x"
    When make config resolves its connection for the environment "qa"
    Then the connection goes to the host "db.example", port 5432 and database "eventlog"

  Scenario: A variable with the wrong type names the variable
    Given the variable "EVENTLOG_INDEX_BUILDER_INTERVAL_SECONDS" is "soon"
    When the operator runs "config get index_builder.interval_seconds"
    Then the command fails with a message that contains "(from EVENTLOG_INDEX_BUILDER_INTERVAL_SECONDS)"

  Scenario: A raw ? in the pg.url password does not show the password in the message
    Given the variable "EVENTLOG_PG_URL" is "postgres://app:12?Xy9z@db.example/eventlog"
    When the operator runs "config env"
    Then the command fails with a message that contains "pg.url can give only user and password in its query"
    And the command does not print "Xy9z"

  Scenario: A raw ? before a keyword in the pg.url password does not show the keyword
    Given the variable "EVENTLOG_PG_URL" is "postgres://app:qa1?host&qa2@db.example/eventlog"
    When the operator runs "config env"
    Then the command fails with a message that contains "pg.url can give only user and password in its query"
    And the command does not print "qa1"
    And the command does not print "host"
    And the command does not print "qa2"

  Scenario: A raw ? after a / in the pg.url password does not show the keyword
    Given the variable "EVENTLOG_PG_URL" is "postgres://app:qa1/qa2?host&qa3@db.example/eventlog"
    When the operator runs "config env"
    Then the command fails with a message that contains "pg.url can give only user and password in its query"
    And the command does not print "qa1"
    And the command does not print "qa2"
    And the command does not print "host"
    And the command does not print "qa3"

  Scenario: A raw # in the pg.url password does not show the keyword
    Given the variable "EVENTLOG_PG_URL" is "postgres://app:qa1?host#qa2@db.example/eventlog"
    When the operator runs "config env"
    Then the command fails with a message that contains "pg.url can give only user and password in its query"
    And the command does not print "qa1"
    And the command does not print "host"
    And the command does not print "qa2"

  Scenario: get refuses a secret key, so only env prints a secret
    Given the variable "EVENTLOG_PG_PASSWORD" is "qa-secret-get"
    When the operator runs "config get pg.password"
    Then the command fails with a message that contains "pg.password is a secret"
    And the command does not print "qa-secret-get"

  Scenario: env prints each process key as a shell variable, also a value with a quote
    Given the variable "EVENTLOG_PORTAL_WEB_ROOT" is "/srv/it's here"
    And the variable "EVENTLOG_PG_SETUP_PASSWORD" is "qa-only"
    When the operator runs "config env"
    Then the command prints a line "export EVENTLOG_PG_DATABASE='eventlog'"
    And the shell reads "EVENTLOG_PORTAL_WEB_ROOT" from the output as "/srv/it's here"

  Scenario Outline: apply and init refuse the environment of the QA build
    When the operator runs "config <command> --env defaults"
    Then the command fails with a message that contains "holds only config.default.json"

    Examples:
      | command |
      | apply   |
      | init    |

  Scenario: The wizard takes the variable, then the default, for an empty answer
    Given the variable "EVENTLOG_CONNECTION_WATCHER_INTERVAL_MS" is "2000"
    When the operator answers the wizard for the environment "qa":
      | key                            | answer |
      | connection_watcher.interval_ms |        |
      | index_builder.interval_seconds       |        |
    Then the file "config.qa.json" now sets "connection_watcher.interval_ms" to 2000
    And the file "config.qa.json" does not set "index_builder.interval_seconds"

  Scenario: The wizard writes a build setting into the object build
    When the operator answers the wizard for the environment "qa":
      | key                | answer |
      | limits.batch_items | 500    |
    Then the file "config.qa.json" now sets "limits.batch_items" to 500
    And the wizard printed "A build setting: the setup of a new database or make upgrade applies it." 19 times

  Scenario: The wizard asks again after an incorrect value
    When the operator answers the wizard for the environment "qa":
      | key                      | answer |
      | index_builder.interval_seconds | soon   |
      | index_builder.interval_seconds | 60     |
      | index_builder.interval_seconds | 50     |
    Then the wizard printed "Try again." 2 times
    And the file "config.qa.json" now sets "index_builder.interval_seconds" to 50

  Scenario: The wizard asks again when a variable has the wrong type and the answer is empty
    Given the variable "EVENTLOG_INDEX_BUILDER_INTERVAL_SECONDS" is "soon"
    When the operator answers the wizard for the environment "qa":
      | key                      | answer |
      | index_builder.interval_seconds |        |
      | index_builder.interval_seconds | 50     |
    Then the wizard printed "Try again." 1 times
    And the file "config.qa.json" now sets "index_builder.interval_seconds" to 50

  Scenario: The wizard asks again after a refused pg.url, and does not show it
    When the operator answers the wizard for the environment "qa":
      | key    | answer                                                             |
      | pg.url | postgres://qa:qa-secret-wizard@db.example/eventlog?sslmode=disable |
      | pg.url | postgres://qa:qa-secret-wizard@db.example/eventlog                 |
    Then the wizard printed "Try again." 1 times
    And the wizard did not print "qa-secret-wizard"
    And the file "config.qa.json" now sets "pg.url" to the text "postgres://qa:qa-secret-wizard@db.example/eventlog"

  Scenario: The wizard does not show a secret
    When the operator answers the wizard for the environment "qa":
      | key         | answer             |
      | pg.password | qa-secret-not-seen |
    Then the wizard did not print "qa-secret-not-seen"
    And the file "config.qa.json" now sets "pg.password" to the text "qa-secret-not-seen"

  Scenario: The wizard does not show a secret on a terminal
    When the operator answers the wizard on a terminal for the environment "qa":
      | key         | answer             |
      | pg.password | qa-secret-not-seen |
    Then the wizard did not print "qa-secret-not-seen"
    And the file "config.qa.json" now sets "pg.password" to the text "qa-secret-not-seen"

  Scenario: The wizard makes a replaced file private
    Given the file "config.qa.json" sets "index_builder.interval_seconds" to 50
    When the operator answers the wizard for the environment "qa":
      | key         | answer    |
      | replace     | y         |
      | pg.password | qa-secret |
    Then only the owner can read the file "config.qa.json"

  Scenario: apply appends one event for each changed setting, and none for the same values
    Given the configurator applies with the file "config.qa.json" that sets "index_builder.interval_seconds" to 50
    Then the command prints "config: applied 1 runtime setting"
    And the database has 1 more event for setting "index_builder.interval_seconds"
    And the database holds 50 for setting "index_builder.interval_seconds"
    When the configurator applies again
    Then the command prints "config: the database has each runtime value already"
    And the database has 0 more events for setting "index_builder.interval_seconds"

  Scenario: apply gives a removed key its default again
    Given the configurator applies with the file "config.qa.json" that sets "index_builder.interval_seconds" to 50
    When the key "index_builder.interval_seconds" is removed from "config.qa.json"
    And the configurator applies again
    Then the command prints "config: applied 1 runtime setting"
    And the database holds 10 for setting "index_builder.interval_seconds"

  Scenario: apply succeeds for a login that is not a superuser, after its report of the parameters
    Given the configurator applies with the file "config.qa.json" that sets "index_builder.interval_seconds" to 10
    Then the command succeeds
    And the command does not print "cannot read the server parameters"

  Scenario: apply reports a build setting that waits for an upgrade, and changes nothing for it
    Given the configurator applies with the file "config.qa.json" that sets "limits.batch_items" to 500
    Then the command succeeds
    And the command prints "limits.batch_items: the config has 500, the database has 1000. The change is pending until make upgrade"
    And the command prints "config: the database has each runtime value already"
    And the database has 0 more events for setting "limits.batch_items"
    When the key "limits.batch_items" is removed from "config.qa.json"
    And the configurator applies again
    Then the command does not print "is pending until"

  Scenario: apply tells the applied change from the pending change
    Given the file "config.qa.json" sets "limits.batch_items" to 500
    And the configurator applies with the file "config.qa.json" that sets "connection_watcher.interval_ms" to 2000
    Then the command prints "config: applied 1 runtime setting"
    And the command prints "connection_watcher.interval_ms = 2000"
    And the command prints "limits.batch_items: the config has 500, the database has 1000. The change is pending until make upgrade"
    And the database holds 2000 for setting "connection_watcher.interval_ms"
    And the database holds 10 for setting "index_builder.interval_seconds"

  Scenario: apply changes nothing when one of two values is not valid
    Given the file "config.qa.json" sets "index_builder.interval_seconds" to 60
    And the configurator applies with the file "config.qa.json" that sets "connection_watcher.interval_ms" to 2000
    Then the command fails with a message that contains "index_builder.interval_seconds: 60 is more than 59"
    And the database has 0 more events for setting "connection_watcher.interval_ms"
    And the database holds 1000 for setting "connection_watcher.interval_ms"

  Scenario: The entry point changes nothing when one of two values in a transaction is not valid
    When the configurator changes "connection_watcher.interval_ms" to 2000 and "index_builder.interval_seconds" to 60 in one transaction
    Then the transaction fails, and the database holds 1000 for "connection_watcher.interval_ms" and 10 for "index_builder.interval_seconds"

  Scenario: apply refuses a login without writer_setting
    Given the writer applies with the file "config.qa.json" that sets "index_builder.interval_seconds" to 50
    Then the command fails with a message that contains "permission denied"
    And the database holds 10 for setting "index_builder.interval_seconds"
