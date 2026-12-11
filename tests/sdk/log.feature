Feature: Write and read events with the SDK
  As a developer of a producer
  I want to append, publish and read events through the SDK
  So that my application uses the entry points without hand-written SQL

  make check-sdk runs these scenarios with Vitest, on one disposable database. Each scenario
  adds its own suffix to the names that it uses, so the scenarios do not share state. Each
  login has only the client roles that its name says (tests/sdk/logins.ts).

  Background:
    Given the writer registers a contract for aggregate "order" and event "placed"

  Scenario: A writer appends an event, and a reader reads it
    When the writer appends event "placed" to aggregate "order" with root "123" and body '{"total": 10}'
    And the reader reads the event
    Then the event has aggregate "order", root "123", event "placed" and version "1.0"
    And the event has the body '{"total": 10}'
    And the event has the login "writer" and the connection of the writer

  Scenario: A read of an event that does not exist returns null
    When the reader reads the event "00000000-0000-0000-0000-000000000000"
    Then the SDK returns null

  Scenario: The SDK passes on the error of the database
    When the writer appends event "placed" to aggregate "order" with root "123" and body '7'
    Then the call fails with a message that contains "invalid contract"

  Scenario: A publisher cannot append to an aggregate of the domain
    When the publisher appends event "placed" to aggregate "order" with root "123" and body '{}'
    Then the call fails with SQLSTATE "42501"

  Scenario: A writer cannot publish
    When the writer publishes event "placed" to aggregate "order" with root "123" and body '{}'
    Then the call fails with SQLSTATE "42501"

  Scenario: A writer appends a batch, and a reader reads each event
    When the writer appends a batch of event "placed" to aggregate "order" with the roots "1", "2" and "3"
    Then the SDK returns 3 event IDs
    And the reader reads the events of the batch with the roots "1", "2" and "3", in this order

  Scenario: A publisher publishes a batch
    When the publisher publishes a batch of event "placed" to aggregate "order" with the roots "4" and "5"
    Then the SDK returns 2 event IDs

  Scenario: A publisher publishes a due batch
    When the publisher publishes a due batch of event "placed" to aggregate "order" with the roots "6" and "7"
    Then the SDK returns 2 event IDs

  Scenario: An invalid body fails the whole batch
    When the writer appends a batch of event "placed" to aggregate "order" with the bodies '{}' and '7'
    Then the call fails with a message that contains "invalid contract"

  Scenario: A repeated append of an idempotent event returns the event that exists
    Given the writer registers an idempotent contract for aggregate "order" and event "requested"
    When the writer appends event "requested" to aggregate "order" with root "9" and body '{"n": 1}'
    And the writer appends event "requested" to aggregate "order" with root "9" again, with body '{"n": 2}'
    Then the SDK returns the ID of the first event
    And the reader reads the event
    And the event has the body '{"n": 1}'

  Scenario: A batch of an idempotent event gives the first ID for equal items
    Given the writer registers an idempotent contract for aggregate "order" and event "requested"
    When the writer appends a batch of event "requested" to aggregate "order" with the roots "1", "1" and "2"
    Then the SDK returns 3 event IDs
    And the first two event IDs are equal, and the third is another
