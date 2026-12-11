Feature: Change and read the settings with the SDK
  As an operator of the event database
  I want to change a setting and read the settings through the SDK
  So that a tool such as make config needs no hand-written SQL

  The configurator login has only writer_setting (RFC 0058). The scenarios share one database,
  so a scenario that changes a setting sets it back to its default, 55 seconds.

  Scenario: The configurator changes a setting and reads the new value
    When the configurator changes setting "pacer.run_length_seconds" to 50
    Then the SDK returns an event ID
    And the configurator reads setting "pacer.run_length_seconds" as 50
    When the configurator changes setting "pacer.run_length_seconds" to 55
    Then the configurator reads setting "pacer.run_length_seconds" as 55

  Scenario: The contract of a setting refuses a value of the wrong type
    When the configurator changes setting "pacer.run_length_seconds" to the text "50"
    Then the call fails with a message that contains "invalid contract"

  Scenario: The contract of a setting refuses a value out of its range
    When the configurator changes setting "pacer.run_length_seconds" to 60
    Then the call fails with a message that contains "invalid contract"

  Scenario: A writer cannot change a setting
    When the writer changes setting "pacer.run_length_seconds" to 50
    Then the call fails with SQLSTATE "42501"

  Scenario: A writer cannot read the settings
    When the writer reads the settings
    Then the call fails with SQLSTATE "42501"
