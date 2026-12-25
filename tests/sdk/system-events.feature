Feature: Append system events with the SDK helpers
  As a developer of an application
  I want helpers for the system events that a client appends
  So that the aggregate, the event, the version and the root are always correct

  Each helper appends with log_insert_with_retry. The root of a coordination event is the
  normalized name of its group or schedule, and the system sets the root of a contract event
  (RFC 0044).

  Background:
    Given the writer registers a contract for aggregate "invoice" and event "sent"

  Scenario: The system sets the root of a contract event
    When the reader reads the event
    Then the event has the root "invoice.sent.1.0" of a contract

  Scenario: A writer removes a contract, but not twice
    When the writer removes version "1.0" of the contract for aggregate "invoice" and event "sent"
    And the reader reads the event
    Then the event has event "contract removed"
    When the writer removes version "1.0" of the contract for aggregate "invoice" and event "sent"
    Then the call fails with SQLSTATE "42704"

  Scenario: A subscription has the normalized group name as its root
    When the writer subscribes group "  Billing  Team " to aggregate "invoice" and event "sent"
    And the reader reads the event
    Then the event has the root "billing team"

  Scenario: A writer removes a subscription
    Given the writer subscribes group "billing" to aggregate "invoice" and event "sent"
    When the writer removes the subscription of group "billing" to aggregate "invoice" and event "sent"
    Then the SDK returns an event ID

  Scenario: A pacer paces and unpaces a group
    Given the writer subscribes group "billing" to aggregate "invoice" and event "sent"
    When the pacer paces group "billing" to 5 events in 1 second
    Then the SDK returns an event ID
    When the pacer unpaces group "billing"
    Then the SDK returns an event ID

  Scenario: A writer cannot pace a group
    Given the writer subscribes group "billing" to aggregate "invoice" and event "sent"
    When the writer paces group "billing" to 5 events in 1 second
    Then the call fails with SQLSTATE "42501"

  Scenario: A limiter limits a group, and removes the limits
    Given the writer subscribes group "billing" to aggregate "invoice" and event "sent"
    When the limiter limits group "billing" to 1 ongoing and 2 unfinished events for each consumer
    Then the SDK returns an event ID
    When the limiter removes the limits of group "billing"
    Then the SDK returns an event ID

  Scenario: A writer cannot limit a group
    Given the writer subscribes group "billing" to aggregate "invoice" and event "sent"
    When the writer limits group "billing" to 1 ongoing and 2 unfinished events for each consumer
    Then the call fails with SQLSTATE "42501"

  Scenario: A scheduler registers and removes a schedule
    When the scheduler registers schedule "Daily  Report" of event "sent" to aggregate "invoice" with root "daily"
    And the reader reads the event
    Then the event has the root "daily report"
    When the scheduler removes schedule "Daily  Report"
    Then the SDK returns an event ID

  Scenario: A writer cannot register a schedule
    When the writer registers schedule "daily report" of event "sent" to aggregate "invoice" with root "daily"
    Then the call fails with SQLSTATE "42501"

  Scenario: A deriver creates and drops a function
    When the deriver creates function "sdk_answer"
    Then function "sdk_answer" returns 42
    When the deriver drops function "sdk_answer"
    Then function "sdk_answer" does not exist

  Scenario: The system rejects an index build with an unexpected definition
    When the indexer schedules index "sdk_index" with the definition "DROP INDEX sdk_index"
    Then the call fails with SQLSTATE "42P17"

  Scenario: A publisher registers two contracts and two subscriptions in bulk
    When the publisher registers the contracts for aggregate "receipt" and the events "sent" and "voided" in bulk
    Then the SDK returns 2 event IDs
    And the reader reads the events of the bulk with the roots "receipt.sent.1.0" and "receipt.voided.1.0" of a contract
    When the publisher subscribes the groups "audit" and "mail" to aggregate "receipt" and event "sent" in bulk
    Then the SDK returns 2 event IDs
