Feature: Read the state of the log with the SDK
  As a developer of the admin portal
  I want to read the structure, the roots, the timelines and the statistics through the SDK
  So that the portal shows the state of the log without hand-written SQL

  The administrator login has reader_structure, reader_aggregate, reader_statistics,
  reader_consumer_queue and writer_profile (RFC 0051). The scenarios share one database, so each scenario reads
  only the rows with its own names.

  Background:
    Given the writer registers a contract for aggregate "order" and event "placed"
    And the writer subscribes group "billing" to aggregate "order" and event "placed"
    And the consumer identifies its connection, listens, and registers in group "billing"

  Scenario: The administrator reads the structure
    When the pacer paces group "billing" to 5 events in 60 seconds
    And the limiter limits group "billing" to 1 ongoing and 2 unfinished events for each consumer
    Then the administrator reads the contract "placed" 1.0 of aggregate "order", in the format json-schema, not idempotent
    And the administrator reads the subscription of group "billing" to aggregate "order", event "placed" and version "1.0", with recovery mode "ACK_RECOVERY" and limit 3
    And the administrator reads the pace of group "billing": 5 events in 60 seconds
    And the administrator reads the limits of group "billing": 1 ongoing and 2 unfinished events for each consumer
    And the administrator reads the consumer of group "billing" as online, with the login "consumer"

  Scenario: The administrator saves its profile and reads it back
    When the administrator saves the profile name "Ada", title "Analyst" and email "ada@example.com"
    Then the administrator reads its profile: "Ada", "Analyst" and "ada@example.com"

  Scenario: The administrator reads the roots and the timeline of a root
    Given the publisher publishes event "placed" to aggregate "order" with root "1" and body '{"n": 1}'
    And the publisher publishes event "placed" to aggregate "order" with root "2" and body '{"n": 2}'
    And the publisher publishes event "placed" to aggregate "order" with root "1" and body '{"n": 3}'
    When the administrator reads the roots of aggregate "order"
    Then the roots are "1" and "2", in root order
    And the page of 1 row after root "1" has root "2"
    And the page of 1 row in descending order after root "2" has root "1"
    And the timeline of root "1" has the bodies '{"n": 1}' and '{"n": 3}', oldest first

  Scenario: The administrator reads the statistics
    Given the publisher publishes event "placed" to aggregate "order" with root "1" and body '{}'
    When the administrator reads the events of the last 14 days
    Then today has 1 event of aggregate "order", which one group got
    And the administrator reads the time to assignment of aggregate "order", event "placed" and group "billing"
    And the administrator reads a log growth with bytes for the current week

  Scenario: The administrator reads the dead letters with their roots, sorted by root
    Given the publisher publishes event "placed" to aggregate "order" with root "7" and body '{}'
    And the consumer gets the notification
    And the consumer confirms the event in group "billing"
    And the publisher publishes event "placed" to aggregate "order" with root "8" and body '{}'
    And the consumer gets the notification
    And the consumer confirms the event in group "billing"
    When the connection of the consumer closes, and the next assignment finds it closed
    Then the dead letters of group "billing" sorted by root are "8" and "7" in descending order, and "7" and "8" in ascending order
    And the administrator reads 2 dead letters of aggregate "order" in the last 7 days

  # A lock on each partition can fill the lock table when there are many aggregates (RFC 0074).
  Scenario: The administrator reads the size of the projections with no lock on a partition
    When the administrator reads the projections in an open transaction
    Then the size of the projection "aggregates" is the size of all its partitions
    And that transaction holds no lock on a partition of an aggregate

  Scenario: A login without reader_aggregate cannot read the roots
    When the reader reads the roots of aggregate "order"
    Then the call fails with SQLSTATE "42501"
