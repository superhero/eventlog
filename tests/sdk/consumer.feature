Feature: Consume events with the SDK
  As a developer of a consumer
  I want to receive, confirm and finalize events through the SDK
  So that my consumer follows SOP 0010 without hand-written SQL

  The consumer uses one connection for all its calls, because the connection ID is the
  consumer ID (ADR B05). The publisher publishes on its own connection.
  A notification takes fewer than 8000 bytes. A large notification leaves out the body, then
  the names, and a list of groups that does not fit (SOP 0010, step 5).

  Background:
    Given the writer registers a contract for aggregate "order" and event "placed"
    And the writer subscribes group "billing" to aggregate "order" and event "placed"
    And the consumer identifies its connection, listens, and registers in group "billing"

  Scenario: A second identification returns the same consumer ID and channel
    When the consumer identifies its connection again
    Then the consumer gets the same ID and the same channel
    And the current connection of the consumer is that ID

  # LISTEN needs no privilege, and the consumer ID is easy to find (ADR E03).
  Scenario: Another login does not find the channel of the consumer with the consumer ID
    Given the reader listens on the channel "consumer_" and the consumer ID
    When the publisher publishes event "placed" to aggregate "order" with root "secret" and body '{"total": 10}'
    Then the consumer gets a notification with root "secret" and body '{"total": 10}'
    And the reader gets nothing on that channel before a later notification on it
    And the channel of the consumer has a random token, and no consumer ID
    And the reader and the administrator read the connection event of the consumer without the channel token

  # The JavaScript number of an ID above 2^53 loses its last digits, so each ID is text (RFC 0056).
  Scenario: Each event ID above 2^53 stays exact as text
    Given the event IDs of the database are above 2^53
    When the connection of the consumer closes
    And the consumer connects again, listens, and registers in group "billing"
    And the publisher publishes event "placed" to aggregate "order" with root "big" and body '{}'
    Then the consumer gets a notification with root "big" and body '{}'
    And the event ID, the consumer ID, the notification, the read of the event and the unconfirmed list give each ID as the same text above 2^53
    And a batch of the publisher gives its event IDs as text above 2^53

  Scenario: The consumer gets a small event with its body
    When the publisher publishes event "placed" to aggregate "order" with root "123" and body '{"total": 10}'
    Then the consumer gets a notification with root "123" and body '{"total": 10}'
    And the notification lists group "billing"
    And the unconfirmed list of group "billing" has the event, with a latency in milliseconds
    And the consumer reads group "billing" for the event

  Scenario: The consumer confirms and finalizes an event
    Given the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
    And the consumer gets the notification
    When the consumer confirms the event in group "billing"
    Then the ongoing list of group "billing" has the event of this consumer
    When the consumer finalizes the event in group "billing"
    Then the ongoing list of group "billing" is empty

  # The test gives its own clock to the wait, so no time decides the result (SOP 0021).
  Scenario: The consumer waits for a slot of the ongoing work, and does not block itself
    Given the limiter limits group "billing" to 1 ongoing and 2 unfinished events for each consumer
    And the publisher publishes 2 events "placed" to aggregate "order", and the consumer confirms the first
    When the consumer confirms the second when it is admitted, and finalizes the first during the wait
    Then the confirmation waited one time
    And the ongoing list of group "billing" has the event of this consumer

  Scenario: A signal stops the wait for a slot
    Given the limiter limits group "billing" to 1 ongoing and 2 unfinished events for each consumer
    And the publisher publishes 2 events "placed" to aggregate "order", and the consumer confirms the first
    When the consumer confirms the second when it is admitted, and its signal stops the wait
    Then the wait ends with an abort, and the second event is unconfirmed

  Scenario: The consumer completes a notification without its body
    When the publisher publishes event "placed" to aggregate "order" with root "123" and a body of 9000 bytes
    Then the consumer gets a notification without its body
    And the consumer completes the notification with the body of 9000 bytes and group "billing"

  Scenario: The consumer completes a notification without its body and its names
    When the publisher publishes event "placed" to aggregate "order" with a root of 9000 bytes and body '{"total": 10}'
    Then the consumer gets a notification without its body and its names, with group "billing"
    And the consumer completes the notification with aggregate "order", the root of 9000 bytes, event "placed", body '{"total": 10}' and group "billing"

  Scenario: The consumer completes a notification without its body, its names and its groups
    Given the writer subscribes 30 more groups, with names of 300 characters, to aggregate "order" and event "placed", and the consumer registers in each
    When the publisher publishes event "placed" to aggregate "order" with a root of 9000 bytes and body '{"total": 10}'
    Then the consumer gets a notification without its body, its names and its groups
    And the consumer completes the notification with aggregate "order", the root of 9000 bytes, event "placed", body '{"total": 10}', group "billing" and the 30 more groups, in name order

  Scenario: Due work waits in the unassigned list
    When the publisher publishes event "placed" to aggregate "order" with root "123", due tomorrow
    Then the unassigned list of aggregate "order" has the event, due tomorrow
    And the expired list of group "billing" is empty
    And the dead-letter list of group "billing" is empty

  Scenario: Finalized work is not a dead letter
    Given the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
    And the consumer gets the notification
    And the consumer confirms the event in group "billing"
    And the consumer finalizes the event in group "billing"
    When the consumer handles the event as a dead letter in group "billing"
    Then the call fails with SQLSTATE "55000"

  Scenario: The consumer unregisters
    When the consumer unregisters from group "billing"
    Then the SDK returns an event ID
    And the consumer gets no unregistration

  Scenario: A recovered event comes to a new consumer with the next attempt number
    Given the writer subscribes group "tasks" to aggregate "order" and event "placed", with recovery mode "DLQ_RECOVERY" and limit 2
    And the consumer registers in group "tasks"
    And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
    And the consumer gets the notification with attempt 1
    And the consumer confirms the event in group "tasks"
    When the connection of the consumer closes
    And the consumer connects again, listens, and registers in group "tasks"
    Then the consumer gets the notification with attempt 2, for group "tasks"
    And the consumer completes the notification with attempt 2

  Scenario: Another connection unregisters the consumer
    When the writer unregisters the consumer from group "billing"
    Then the consumer gets an unregistration from group "billing" by the connection of the writer

  Scenario: Handlers that run at the same time send their SDK statements one after the other
    Given the consumer listens with handlers that complete, confirm and finalize each event
    When the publisher publishes 10 events "placed" to aggregate "order", 3 without their body in the notification, while the consumer sends other SDK calls and a failed call
    Then each call gives its own result, and the failed call gives its own error
    And the consumer client ran one statement at a time
    And the ongoing list of group "billing" is empty

  Scenario: The chain of a client costs little for each call
    When the test runs 20000 calls on a client that answers at once, and 1000 calls on the consumer connection, through the chain and without it
    Then the test reports the cost of the chain for each call
