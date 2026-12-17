Feature: Batch writes
  As a producer
  I want to append or publish one event for many roots in one call
  So that a large write needs one round trip, not one for each event

  A batch has one aggregate, event and version, and its own root and body for each item (RFC
  0052). The system supports no batch of different events, because it would lock more
  aggregates and consumer groups until the commit. Each item follows the rules of a single
  append or publication.

  Rule: A batch stores each item as one event

    @pgtap:batch-writes
    Scenario: An append batch stores each root and body in the order of the items
      Given a contract for aggregate "qa-batch" and event "created"
      When the writer appends a batch of the roots "1", "2" and "3" with log_insert_batch_with_retry
      Then the log has one event for each root, with its body
      And the returned event IDs have the order of the items
      And no consumer group gets the events

    @pgtap:batch-writes
    Scenario: A publish batch queues each event
      Given a consumer group "qa-batch" subscribes to the event
      When the publisher publishes a batch of two items with log_insert_and_queue_batch_with_retry
      Then the consumer group has one queued event for each item
      And each event has its own "event queued" event

    @pgtap:batch-writes
    Scenario: Each item of a due batch has its own due time and deadline
      When the publisher publishes a batch with log_insert_and_queue_due_batch_with_retry
      Then each queued event has the due time and the deadline of its item

  Rule: An append batch accepts the events that a single append accepts

    @pgtap:batch-writes
    Scenario: An append batch registers two contracts
      When the writer appends a batch of two "contract registered" events with log_insert_batch_with_retry
      Then the log has two contract events, and the system sets the root of each

    @pgtap:batch-writes
    Scenario Outline: An append batch runs the checks of a single append
      When the caller appends a batch with <problem>
      Then the call fails with SQLSTATE "<sqlstate>"

      Examples:
        | problem                                        | sqlstate |
        | a system event that only the system appends    | 42501    |
        | a coordination event with a wrong root          | 22023    |
        | an aggregate that the system reserves           | 42501    |

  Rule: A batch fails as a whole

    @pgtap:batch-writes
    Scenario: An invalid item fails the batch with the error of a single append
      When the writer appends a batch whose second body does not match the contract
      Then the call raises "invalid contract qa-batch/created/1.0"
      And the log has no event of the batch

    @pgtap:write-retry
    Scenario: A batch runs again as a whole after a deadlock or a lock timeout
      When each attempt of a batch raises a deadlock
      Then the batch is attempted three times, and the deadlock is raised
      And the error has the original SQLSTATE, message, detail and hint
      When each attempt of a due batch raises a lock timeout
      Then the due batch is attempted three times, and the lock timeout is raised

    @pgtap:batch-writes
    Scenario Outline: A batch that breaks a rule is rejected
      When the caller sends a batch with <problem>
      Then the call fails with SQLSTATE "<sqlstate>"

      Examples:
        | problem                                  | sqlstate |
        | more roots than bodies                   | 22023    |
        | no array of roots                        | 22023    |
        | more due times than bodies               | 22023    |
        | a deadline before its due time           | 22023    |
        | 1001 items                               | 54000    |
        | a system aggregate in a publication      | 42501    |
