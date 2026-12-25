Feature: The upgrade of the definitions
  As an operator of the event database
  I want to change a build setting on a database that has data
  So that I do not need a new database, and lose no value that I set

  make upgrade replaces each routine whose definition is not the one of the build, with one event
  "routine replaced" for each, in one transaction (RFC 0058, "The upgrade step"). Each scenario
  has a disposable database of its own, from a build in its temporary root. The upgrader has the
  roles deriver_log, reader_aggregate and writer_setting only.

  Scenario: An upgrade changes the build values, and keeps the values of the operator
    Given a fixture database starts from the build of the environment "qa"
    And the file "config.operator.json" sets "connection_watcher.interval_ms" to 2000
    And the file "config.operator.json" sets "index_builder.interval_seconds" to 20
    And the configurator applies the environment "operator" to the fixture database
    And the group "qa explicit" subscribes with the mode "DLQ_RECOVERY" and the limit 7
    And the group "qa default" subscribes without a mode or a limit
    When the file "config.next.json" sets "limits.batch_items" to 3
    And the file "config.next.json" sets "recovery.default_mode" to the text "NO_RECOVERY"
    And the file "config.next.json" sets "recovery.default_limit" to 9
    And the upgrader upgrades the fixture database to the environment "next"
    Then the command prints "upgrade: limits.batch_items: from 1000 to 3"
    And the command prints "upgrade: recovery.default_mode: from ACK_RECOVERY to NO_RECOVERY"
    And the command prints "upgrade: replaced 7 routines"
    And only these definitions are different from the default database:
      | routine                                   |
      | consumer_group_recovery                   |
      | log_insert_and_queue_batch_with_retry     |
      | log_insert_and_queue_due_batch_with_retry |
      | log_insert_batch_with_retry               |
      | log_insert_checked                        |
      | log_insert_with_retry                     |
      | on_consumer_group_subscription_registered |
    And each routine has the definition, the owner and the grants of a new database of the environment "next"
    And the fixture database holds 2000 for the setting "connection_watcher.interval_ms"
    And the fixture database holds 20 for the setting "index_builder.interval_seconds"
    And the job "index builder" has the schedule "20 seconds"
    And the group "qa explicit" has the mode "DLQ_RECOVERY" and the limit 7
    And the group "qa default" has the mode "ACK_RECOVERY" and the limit 3
    When the group "qa later" subscribes without a mode or a limit
    Then the group "qa later" has the mode "NO_RECOVERY" and the limit 9
    And each batch entry point refuses a batch of 4 events with the message "a batch has 4 items, and the limit is 3", and appends nothing
    When the upgrader upgrades the fixture database again
    Then the command prints "upgrade: the database has each definition already"
    And the second upgrade appended no event
    And a replay of the events gives the same structure, the same definitions and the same jobs

  Scenario: An upgrade stops before it loses a build value of the operator
    Given the file "config.qa.json" sets "limits.batch_items" to 3
    And a fixture database starts from the build of the environment "qa"
    And the file "config.next.json" sets "limits.read_rows" to 20000
    When the upgrader upgrades the fixture database to the environment "next"
    Then the command fails with a message that contains "limits.batch_items: the database has 3, and the config sets no value, so the build has the default 1000"
    And the upgrade changed no definition and appended no event
    When the file "config.next.json" sets "limits.batch_items" to 3
    And the upgrader upgrades the fixture database again
    Then the command prints "upgrade: limits.read_rows: from 10000 to 20000"
    And each batch entry point appends a batch of 3 events
    And each batch entry point refuses a batch of 4 events with the message "a batch has 4 items, and the limit is 3", and appends nothing

  Scenario: An upgrade stops before it loses a value of a setting that was a runtime setting
    Given a fixture database starts from the build of the environment "qa"
    And its closures read "recovery.default_mode" at run time, and the operator set it to "DLQ_RECOVERY"
    When the upgrader upgrades the fixture database to the environment "next"
    Then the command fails with a message that contains "recovery.default_mode: the database has DLQ_RECOVERY, a value from the time when it was a runtime setting, and the build has ACK_RECOVERY"
    And the upgrade changed no definition and appended no event
    When the file "config.next.json" sets "recovery.default_mode" to the text "DLQ_RECOVERY"
    And the upgrader upgrades the fixture database again
    Then the command prints "upgrade: recovery.default_mode: from ACK_RECOVERY to DLQ_RECOVERY"
    And work of a group with no matching subscription has the mode "DLQ_RECOVERY"
    When the group "qa later" subscribes without a mode or a limit
    Then the group "qa later" has the mode "DLQ_RECOVERY" and the limit 3

  Scenario: An upgrade stops when it does not know a value, until the config confirms it
    Given a fixture database starts from the build of the environment "qa"
    And its connection watcher is of an earlier release, with constants in place of its build settings
    When the upgrader upgrades the fixture database to the environment "next"
    Then the command fails with a message that contains "connection_watcher.end_second: the value of the database is not known, because its routines are of another release, and the config sets no value. The default is 59. To confirm it, set the value in the config, or in EVENTLOG_CONNECTION_WATCHER_END_SECOND"
    And the command fails with a message that contains "connection_watcher.run_log_seconds: the value of the database is not known"
    And the upgrade changed no definition and appended no event
    When the file "config.next.json" sets "connection_watcher.end_second" to 58
    And the file "config.next.json" sets "connection_watcher.run_log_seconds" to 600
    And the upgrader upgrades the fixture database again
    Then the command prints "upgrade: connection_watcher.end_second: the value of the database is not known, because its routines are of another release. The build has 58"
    And only these definitions are different from the default database:
      | routine           |
      | connections_watch |

  Scenario: A login without the roles of an upgrade changes nothing
    Given a fixture database starts from the build of the environment "qa"
    And the file "config.next.json" sets "limits.batch_items" to 3
    When the configurator upgrades the fixture database to the environment "next"
    Then the command fails with a message that contains "permission denied"
    And the upgrade changed no definition and appended no event
