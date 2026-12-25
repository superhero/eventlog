Feature: The build settings
  As an operator of the event database
  I want the build to write each build setting into the definitions
  So that one config file holds the values, and no call reads a setting

  A build runs as a process in a temporary root, with a copy of sql/ and lineage/ and with the
  config files of the scenario only. It gets no EVENTLOG_ variable of the machine, so a config of
  the developer does not change a result (RFC 0058, "Evidence", scenario 1). A fixture database
  is a disposable database from the files of that build. The default database is from the build of
  QA, which has the defaults only.

  Scenario: A second build gives the same files
    When the build runs in the fixture root
    And the build runs again in the fixture root
    Then the second build has the same files with the same text as the first

  Scenario: A batch limit changes only the batch entry points
    Given the file "config.qa.json" sets "limits.batch_items" to 3
    When a fixture database starts from the build of the environment "qa"
    Then only these definitions are different from the default database:
      | routine                                   |
      | log_insert_and_queue_batch_with_retry     |
      | log_insert_and_queue_due_batch_with_retry |
      | log_insert_batch_with_retry               |
    And each batch entry point appends a batch of 3 events
    And each batch entry point refuses a batch of 4 events with the message "a batch has 4 items, and the limit is 3", and appends nothing

  Scenario: The body limit and the write retry have the values of the config
    Given the file "config.qa.json" sets "limits.event_body_bytes" to 2048
    And the file "config.qa.json" sets "writes.retry_attempts" to 2
    And the file "config.qa.json" sets "writes.retry_pause_ms" to 200
    When a fixture database starts from the build of the environment "qa"
    Then an append of a body of 2048 bytes succeeds
    And an append of a body of 2049 bytes fails with the message "event body of 2049 bytes exceeds the limit of 2048 bytes"
    And an append that gets a lock timeout each time makes 2 attempts, with a pause of 400 ms or more

  Scenario: The read limit and the pauses of the pacer have the values of the config
    Given the file "config.qa.json" sets "limits.read_rows" to 20000
    And the file "config.qa.json" sets "pacer.failure_pause_ms" to 50
    And the file "config.qa.json" sets "pacer.failure_pause_max_ms" to 1000
    When a fixture database starts from the build of the environment "qa"
    Then each list read accepts a row limit of 20000, and refuses 20001 with the message "row limit 20001 is not between 1 and 20000"
    And the pauses of the pacer after failures 1 to 6 are "0.1, 0.2, 0.4, 0.8, 1, 1" seconds

  Scenario: A value out of its range stops the build
    Given the file "config.qa.json" sets "limits.batch_items" to 0
    When the build of the environment "qa" runs in the fixture root
    Then the command fails with a message that contains "limits.batch_items: 0 is less than 1"

  Scenario: A read limit below the largest request of the portal stops the build
    Given the file "config.qa.json" sets "limits.read_rows" to 9999
    When the build of the environment "qa" runs in the fixture root
    Then the command fails with a message that contains "limits.read_rows: 9999 is less than 10000"
