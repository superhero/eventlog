Feature: Change and read the settings with the SDK
  As an operator of the event database
  I want to change a setting and read the settings through the SDK
  So that a tool such as make config needs no hand-written SQL

  The configurator login has only writer_setting (RFC 0058). The scenarios share one database,
  so a scenario that changes a setting sets it back to its default, 1000 milliseconds.

  Scenario: The configurator changes a setting and reads the new value
    When the configurator changes setting "connection_watcher.interval_ms" to 2000
    Then the SDK returns an event ID
    And the configurator reads setting "connection_watcher.interval_ms" as 2000
    When the configurator changes setting "connection_watcher.interval_ms" to 1000
    Then the configurator reads setting "connection_watcher.interval_ms" as 1000

  Scenario: The contract of a setting refuses a value of the wrong type
    When the configurator changes setting "connection_watcher.interval_ms" to the text "2000"
    Then the call fails with a message that contains "invalid contract"

  Scenario: The contract of a setting refuses a value out of its range
    When the configurator changes setting "connection_watcher.interval_ms" to 60000
    Then the call fails with a message that contains "invalid contract"

  Scenario: A writer cannot change a setting
    When the writer changes setting "connection_watcher.interval_ms" to 2000
    Then the call fails with SQLSTATE "42501"

  Scenario: A writer cannot read the settings
    When the writer reads the settings
    Then the call fails with SQLSTATE "42501"
