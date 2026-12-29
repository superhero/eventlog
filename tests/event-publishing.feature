Feature: Publish stored events to consumer groups
  As an event publisher
  I want to queue each published event for its matching consumer groups
  So that each group can consume its subscribed events

  Each scenario starts with an isolated database initialized from the project SQL.
  All scenario connections use non-superuser logins that do not own application objects.
  The event publisher inherits publisher_log; event writers and consumers inherit writer_log.
  No login has direct table privileges. A consumer that fetches omitted values also inherits reader_log.
  Contracts are registered by appending "contract registered" events to aggregate "system contract".
  A test observer has explicit SELECT grants on log, consumer_groups, consumers, and consumer_queues.
  Subscriptions are registered through coordination events using log_insert_with_retry.
  Consumers register with consumers_register_with_retry, confirm with consumers_confirm_with_retry,
  and unregister with consumers_unregister_with_retry. "Confirms" and "sends "event confirmed"" mean a call
  of consumers_confirm_with_retry.
  Publishing uses log_insert_and_queue_with_retry and returns the stored event ID through its OUT parameter.
  A publication appends, in one transaction: the event; when at least one group matches, "event queued" on aggregate
  "system consumer coordination" with {"event_id", "aggregate", "consumer_group_names"}, plus "consumer_ids" with the
  consumer chosen in each group, or null, at the same positions, when at least one group has a free consumer; and for
  each older waiting event that goes to free consumers, one "event assigned" with {"event_id", "consumer_group_names",
  "consumer_ids"}. Projections build consumer_queues from those events.
  A free consumer is online and has no unconfirmed work in the group. Each group's waiting events go to free
  consumers oldest publication first, after each publication, registration, confirmation and unregister (RFC 0023).
  "event finalized" has the same body as "event confirmed", and is the event of
  consumers_finalize_with_retry. In a group with limits, the assignment also runs after it (RFC 0069).
  An unregister appends one "event released" with {"event_id", "consumer_group_name", "consumer_id"} for each
  event that the consumer has not confirmed.
  An operator with reader_consumer_queue reads the queue through four lists: consumer_queue_read_ongoing,
  consumer_queue_read_unconfirmed, consumer_queue_read_unassigned and consumer_queue_read_dead_letters. Each
  list takes the optional filters aggregate_filter and group_filter, and row_limit. The ongoing, unconfirmed and
  dead-letter lists also take consumer_filter.
  Queue times are the timestamps in the IDs of the events that set them.
  SQL CALL statements pass NULL as the output placeholder; PostgreSQL generates the ID.
  Each call runs as its own transaction unless a scenario explicitly opens a transaction.
  Subscriptions match the aggregate and the event with ltree patterns, and the version exactly.
  The matching groups are resolved at registration (RFC 0038).
  General event validation and subscription matching are covered in their existing features.

  @pgtap:queue-events @pgtap:behavior
  Scenario: Queue one reference per matching group
    Given two consumer groups subscribe to the event
    And one group has multiple matching subscriptions
    When the event publisher publishes a valid event
    Then the event is stored with the returned ID
    And one "event queued" event lists both groups once each, in name order
    And exactly one queue entry per matching group references that ID
    And groups without online consumers have SQL NULL consumer_id and lifecycle timestamps
    And the "event queued" event lists the consumer of each group with a free consumer, selected using the queue assignment order, and null for the other groups
    And no "event assigned" event is appended for the published event
    And the assignment time of each assigned queue entry equals the timestamp in the "event queued" event ID

  @pgtap:queue-waiting
  Scenario: Leave out the consumer list when no consumer is free
    Given no matching group has a free consumer
    When the event publisher publishes a valid event
    Then the "event queued" event has no "consumer_ids"
    And every queue entry of the event waits

  @pgtap:queue-events
  Scenario: Append only the event when no group subscribes
    Given no group subscribes to the event
    When the event publisher publishes a valid event
    Then no "event queued" or "event assigned" event is appended

  @pgtap:queue-events
  Scenario Outline: Only a publication appends queue events
    When the event writer appends "<event>" through log_insert_with_retry
    Then the call raises SQLSTATE 42501
    And no queue entry changes

    Examples:
      | event          |
      | event queued   |
      | event assigned |

  @pgtap:queue-plans-after-empty-analyze
  Scenario: The queue statements keep their index plans when an analyzed empty queue grows
    Given consumer_queues was analyzed while it was empty
    And one session published, confirmed, finalized, released, expired, recovered and dead-lettered work, and stepped the pacer, so it keeps its plans
    When 40000 rows of history, 10000 waiting rows and 10000 due rows are added, with no analyze
    And the session runs each path again, with its kept plans, with custom plans and with generic plans
    Then no path reads consumer_queues with a sequential scan
    And no path reads all rows of a group, or the waiting work of all groups
    And each routine that these plans need keeps its planner settings

  @pgtap:queue-history
  Scenario: Registration does not queue historical events
    Given an event was published before its matching subscription was registered
    When the event publisher publishes another matching event
    Then only the new event is queued for that group

  @pgtap:behavior @pgtap:log-procedures
  Scenario: Append without publishing
    Given a consumer group subscribes to the event
    When the event writer appends a valid event using log_insert_with_retry
    Then the event is stored
    And no queue entry references that event

  @pgtap:contract-versions
  Scenario: A removed contract version is never given out again
    Given version 1.0 of "qa-alloc", "created" is registered and removed
    When a minor change is registered
    Then it gets version 1.1, read from the contract events in the log
    And major versions compare as integers, so 11.0 follows 10.0
    And the allocation query reads the partial index log_contract_root
    And a removal of a contract that does not exist is rejected with SQLSTATE 42704

  @qa:write-api
  Scenario: A contract registration needs READ COMMITTED
    When a writer registers a contract under REPEATABLE READ or SERIALIZABLE
    Then the call fails with SQLSTATE 25000
    And under READ COMMITTED the registration succeeds

  @pgtap:roots
  Scenario: Each event has the root of its instance
    When the event writer appends an event of aggregate "qa-roots" with root "123"
    Then the log stores root "123", and event_read returns it
    And an empty or missing root is rejected with SQLSTATE 23514 or 23502

  @pgtap:roots
  Scenario: System events get the root of their object
    Then the root of a contract event is "aggregate.event.version", set by the system
    And the root of a structure event is the name of its object
    And the root of a "connection registered" event is the connection ID
    And the root of "event queued" is the ID of the queued event
    And log_insert_with_retry rejects a coordination or structure event with another root, with SQLSTATE 22023

  @qa:queue-notifications
  Scenario: A notification holds the root
    When the event publisher publishes an event with root "1"
    Then the notification is [event ID, aggregate, root, event, version, body, body left out, groups, attempt]

  @pgtap:subscription-versions @pgtap:queue-history
  Scenario: Removing a subscription preserves already queued events
    Given a published event is queued for a subscribed group
    When the subscription is removed through a coordination event
    And the event publisher publishes another matching event
    Then the original queue entry remains
    And the new event is not queued for that group

  @qa:queue-notifications
  Scenario: Roll back publication
    Given a consumer group subscribes to the event
    When the event publisher publishes a valid event inside an explicit transaction
    And rolls back that transaction
    Then neither the event nor its queue entries persist

  @qa:write-api @pgtap:behavior
  Scenario: A queue insertion failure rolls back the stored event
    Given a consumer group subscribes to the event
    And a fixture-only constraint rejects queue insertion for that group
    When the event publisher publishes a valid event
    Then the call raises the constraint violation
    And neither the event nor any of its queue entries persist

  @qa:write-api
  Scenario: Invalid publication leaves no event or queue entries
    Given a valid contract and a matching subscription
    When the event publisher publishes an event that violates the contract
    Then the call raises the validation error
    And neither the event nor any queue entries persist

  @qa:write-api
  Scenario: A publication failure aborts its caller's transaction
    Given a consumer group subscribes to the event
    When the event publisher publishes an invalid event inside an explicit transaction
    Then the call raises the validation error and the transaction is aborted
    When the event publisher rolls back that transaction
    Then neither the event nor any queue entries persist

  @pgtap:subscription-versions
  Scenario: Publish only to subscribers of the event version
    Given billing has overlapping event pattern subscriptions for version 1.0
    And shipping subscribes to the event only at version 2.0
    When the event publisher publishes version 1.0
    Then billing receives exactly one queue entry and shipping receives none

  @pgtap:queue-assignment @pgtap:queue-events
  Scenario: Assign to the least recently confirmed free consumer
    Given a matching consumer group has online consumers with different queue histories
    When an event is queued for that group
    Then only consumers without unconfirmed work in the group are eligible
    And the oldest latest confirmation is selected, with NULL first
    And ties use the oldest latest assignment with NULL first, then consumer_id
    And the assigned consumer_id is recorded in the "event queued" event and projected to the queue
    And confirmation and finalization timestamps remain SQL NULL

  @pgtap:queue-assignment
  Scenario: Wait when every online consumer has unconfirmed work
    Given every online consumer in the group has unconfirmed work in the group
    When another event is queued
    Then the queue row waits with SQL NULL consumer_id

  @pgtap:queue-waiting
  Scenario: A new publication waits behind older waiting work
    Given the group has a waiting event and a free consumer
    When another event is published
    Then the free consumer gets the older event
    And the new event waits

  @pgtap:queue-waiting
  Scenario: A registration assigns the oldest waiting event
    Given the group has waiting events
    When a consumer registers in the group
    Then it gets the oldest waiting event and no other
    And one "event assigned" records the assignment

  @pgtap:queue-assignment
  Scenario: Queue without assigning when the group has no online consumers
    Given the matching group has no registered consumers or only offline consumers
    When an event is queued
    Then the queue row is stored with SQL NULL consumer_id and assignment timestamp

  @qa:queue-assignment
  Scenario Outline: Serialize assignment for concurrent publications across aggregates
    Given two online consumers in one group subscribe to two different aggregates
    And publisher A has published an event and holds its transaction open
    When publisher B publishes to the other aggregate
    Then publisher B waits for the consumer group lock
    When publisher A ends its transaction with <action>
    Then publisher B selects according to the <history> queue history
    And the event and assignment follow the same transaction outcome

    Examples:
      | action   | history   |
      | COMMIT   | committed |
      | ROLLBACK | remaining |

  @qa:queue-assignment
  Scenario: Publications to unrelated groups do not wait for each other
    Given publisher A has published an event matched only by group "billing" and holds its transaction open
    When publisher B publishes an event matched only by group "shipping"
    Then publisher B completes without waiting

  @qa:queue-notifications @qa:consumer-unregister
  Scenario: Notify the selected consumer after commit
    Given an online consumer listens on the quoted channel that connections_identify returned
    When a publisher queues an event assigned to that consumer inside a transaction
    Then no notification is delivered before the publisher commits
    When the publisher commits
    Then the notification comes on the channel of the assigned consumer
    And its JSON payload is [event_id, aggregate, root, event, version, event_body, false, groups, 1]
    And groups lists the consumer's groups for that event, in name order
    And the attempt number of a first assignment is 1 (RFC 0057)

  @pgtap:notification-channel
  Scenario: The number of connections does not change the cost of a notification
    Given 20,000 recorded connections
    When a publisher publishes an event that goes to 3 consumers
    Then the publication reads 3 connection rows, each by its primary key

  @pgtap:notification-groups
  Scenario: Publish when a consumer's groups do not fit in a notification
    Given one online consumer is in 120 groups of 70 characters that all match "qa-wide", "created"
    When a publisher publishes an event for "qa-wide", "created"
    Then the publication succeeds
    And the notification gives groups as null, within the size limit, so the consumer fetches them (RFC 0036, M6)
    And the consumer reads its groups with consumer_queue_read_groups
    And another consumer of the same event, with a list that fits, keeps the full form and its groups
    And each consumer gets the highest attempt number of its groups, and 1 for a group that was not recovered (RFC 0057)

  @qa:queue-notifications
  Scenario Outline: Do not notify without a committed new assignment
    Given listeners subscribe to the consumer channels
    When <operation>
    Then no consumer notification is delivered for that attempt

    Examples:
      | operation                                         |
      | an assigned publication is rolled back            |
      | a direct queue insert uses ON CONFLICT DO NOTHING |
      | an event is queued without any online consumer    |

  @qa:queue-notifications
  Scenario: Notify every assigned consumer across matching groups
    Given two matching groups have different online consumers
    And another matching group has no online consumer
    When one event is published
    Then both assigned consumers receive the full event tuple on their own channels, each with its own groups
    And the unassigned group retains its queue row without a notification

  @qa:queue-notifications
  Scenario Outline: Keep event notifications below the byte limit
    Given the largest serialized full tuple among the recipients is <size>
    When the event is published to assigned consumers
    Then every recipient's notification is <payload>
    And the complete event remains stored unchanged

    Examples:
      | size                          | payload                                                                                |
      | 7999 bytes                    | [event_id, aggregate, root, event, version, event_body, false, groups, 1] |
      | 8000 bytes                    | [event_id, aggregate, root, event, version, null, true, groups, 1]        |
      | oversized due to UTF-8 body   | [event_id, aggregate, root, event, version, null, true, groups, 1]        |
      | oversized even without a body | [event_id, null, null, null, version, null, true, groups, 1]              |

  @qa:queue-notifications
  Scenario: Choose one notification form for all recipients of an event
    Given two recipients of one event have group lists of different lengths
    And the full tuple fits for the shorter list but not for the longer list
    When the event is published
    Then both recipients receive the form without the body, each with its own groups

  @pgtap:event-read @qa:write-api
  Scenario: A reader fetches omitted values by event ID
    Given a consumer received a notification whose seventh element is true
    And its login also inherits reader_log
    When it selects from event_read with the event_id
    Then it receives the complete stored event
    And a login without reader_log cannot call event_read

  @qa:queue-notifications
  Scenario: Distinguish a complete JSON null body from omitted event data
    Given the contract accepts JSON null
    When the JSON null event is published
    Then its notification body is null and its seventh element is false

  @qa:queue-notifications
  Scenario: A consumer in several matching groups receives one notification
    Given the same consumer ID is online in multiple matching groups
    When one event is published
    Then each group receives a queue row assigned to that consumer
    And the consumer receives exactly one notification, whose groups list every one of those groups
    And an event assigned to it in those groups at different times gives one notification each

  @qa:queue-notifications
  Scenario: Include the contract version in every notification
    Given consumers subscribe to versions 1.0 and 2.0 of the same event
    When an event is published using version 2.0
    Then the fifth tuple position is the integer 2
    And oversized fallbacks also retain that version

  @qa:queue-notifications
  Scenario: Several events in one transaction deliver distinct notifications after commit
    Given two matching groups have different online consumers
    When a publisher appends events with versions 1.0 and 2.0 in one transaction
    Then no consumer receives a notification before commit
    When the publisher commits
    Then each consumer receives the first event only, because it has unconfirmed work
    And the second event waits
    When each consumer confirms the first event
    Then each consumer receives the second event, once for each group in which it gets it
    And each consumer receives the two distinct events in publication order
    And each tuple carries its own event ID, body and contract version

  @qa:queue-notifications
  Scenario: Roll back every event and notification in a publication batch
    Given several events have been published to multiple groups in one transaction
    When the publisher rolls back
    Then none of those events or queue rows persist
    And none of their consumer notifications are delivered

  @qa:queue-notifications
  Scenario: A later group failure leaves no partial publication or notification
    Given multiple matching groups have online consumers
    And a fixture constraint rejects insertion for a later group in publication order
    When the event publisher publishes an otherwise valid event
    Then the call raises the constraint violation
    And the raised error names the rejected group constraint
    And no event or partial group queue rows survive
    And no consumer receives a notification for the rejected publication

  @qa:queue-notifications
  Scenario: Inactive groups do not prevent delivery to online consumers in other groups
    Given groups billing and shipping subscribe to the event and each has an online consumer
    And another matching group has only offline consumers
    And another matching group has no registered consumers
    When the event publisher publishes a valid event in autocommit mode
    Then the event commits successfully and is visible to another connection
    And every matching group has exactly one queue row referencing that event
    And billing and shipping receive assigned queue rows and their consumer notifications
    And the offline and unregistered groups retain unassigned queue rows
    And those unassigned rows have NULL consumer_id and all lifecycle timestamps
    And no notification is sent for either unassigned group

  @qa:queue-notifications
  Scenario: Commit and queue for every subscribing group when nobody is online anywhere
    Given multiple groups subscribe to the event
    And there are no online consumers in any group anywhere in the database
    When the event publisher publishes a valid event in autocommit mode
    Then the event commits successfully and is visible to another connection
    And every matching group has exactly one unassigned queue row referencing that event
    And consumer_id and all lifecycle timestamps are NULL in every new queue row
    And no consumer notification is sent on any channel

  @qa:queue-notifications
  Scenario: Commit an event without queuing or notifying when no group subscribes
    Given a valid contract but no group has a matching subscription for the event and version
    And consumers may be online for unrelated events
    When the event publisher publishes a valid event in autocommit mode
    Then the procedure succeeds with an event_id
    And the event commits successfully and is visible to another connection
    And no queue row references that event
    And no consumer notification is sent

  Rule: Consumers report progress with their own events

    @pgtap:queue-events
    Scenario: The assigned consumer confirms and then finalizes an event
      Given an event is assigned to a consumer in group "billing"
      When that consumer, on the connection that registered it, confirms the event for the group
      Then the queue entry's confirmation time equals the timestamp in that event ID
      When it finalizes the same event for the group
      Then the queue entry's finalization time equals the timestamp in that event ID

    @pgtap:queue-events
    Scenario Outline: Reject progress that does not follow the assignment
      Given an event is assigned to a consumer in group "billing"
      And <state>
      When <actor> sends "<event>" for the event and group
      Then the call raises SQLSTATE <sqlstate> with a message that contains "<message>"
      And the queue entry is unchanged

      Examples:
        | state                      | actor                                      | event           | sqlstate | message                                  |
        | the event is not confirmed | the assigned consumer                      | event finalized | 55000    | must be confirmed before it is finalized |
        | the event is confirmed     | the assigned consumer                      | event confirmed | 55000    | already confirmed                        |
        | the event is finalized     | the assigned consumer                      | event finalized | 55000    | already finalized                        |
        | the event is not confirmed | another consumer of the group              | event confirmed | 55000    | is not assigned to consumer              |
        | the event is not confirmed | another connection naming the assigned consumer, with the same login | event confirmed | 42501    | registered by another connection         |

    @pgtap:queue-events
    Scenario: A group without an assignment cannot be confirmed
      Given an event is queued but unassigned in group "shipping"
      When a consumer confirms that event for that group
      Then the call raises SQLSTATE 55000 with a message that contains "is not assigned to consumer"

    @pgtap:queue-waiting
    Scenario: Confirmation assigns the next waiting event
      Given a consumer has unconfirmed work and the group has waiting events
      When it confirms that work
      Then it gets the oldest waiting event of the group

    @pgtap:queue-waiting
    Scenario: A finalization assigns nothing in a group with no limits
      Given a consumer has confirmed work, the group has waiting events, and the group has no limits
      When it finalizes that work
      Then the waiting events keep no consumer

    @pgtap:queue-events
    Scenario: Reject a progress event without a consumer ID
      Given an event is assigned to a consumer in group "billing"
      When that consumer appends "event finalized" with consumer_id "not-an-id"
      Then the call raises an error: invalid contract
      And the queue entry is unchanged

    @pgtap:queue-waiting
    Scenario: The append entry point rejects "event confirmed"
      When the event writer appends "event confirmed" through log_insert_with_retry
      Then the call raises SQLSTATE 42501
      And no queue entry changes

    @pgtap:backpressure-limits
    Scenario: The append entry point rejects "event finalized"
      When the event writer appends "event finalized" through log_insert_with_retry
      Then the call raises SQLSTATE 42501, because that call runs no assignment pass

  Rule: An unregister hands back the work that the consumer did not confirm

    @pgtap:consumer-unregister
    Scenario: Release unconfirmed work and keep confirmed work
      Given consumer "d1" in group "unregister" has confirmed event 1 and has event 2 unconfirmed
      And consumer "d2" in the group has event 3 unconfirmed
      When "d1" unregisters from group " Unregister "
      Then one "event released" is appended for event 2, with consumer_id "d1"
      And event 1 stays with "d1"
      And event 2 has no consumer and waits, because "d2" has unconfirmed work
      And event 3 stays with "d2"
      And "d1" is offline

    @qa:consumer-unregister
    Scenario: Released work goes to a free consumer, and is notified after commit
      Given consumer "leaving" has an unconfirmed event in the group
      And consumer "staying" is online and free in the group
      And "staying" listens on its channel
      When "leaving" unregisters inside an explicit transaction
      Then "staying" gets no notification before the commit
      When the transaction commits
      Then the queue entry belongs to "staying"
      And "staying" receives the full notification tuple of the event, as for a publication

    @pgtap:consumer-unregister @qa:consumer-unregister
    Scenario: Without another online consumer, released work waits
      Given the last online consumer of the group has an unconfirmed event
      When it unregisters
      Then one "event released" is appended for that event
      And the queue entry has SQL NULL consumer_id and assignment time
      And the event is in the unassigned list and not in the unconfirmed list

    @pgtap:consumer-unregister
    Scenario: Confirmed work of an offline consumer stays ongoing
      Given a consumer has confirmed an event in the group and has not finalized it
      When the consumer unregisters
      Then no "event released" is appended for that event
      And the event stays with that consumer in the ongoing list

    @pgtap:queue-waiting @pgtap:consumer-unregister
    Scenario: Released work keeps its place in the publication order
      Given consumer "e1" has event 2 unconfirmed and consumer "e2" has event 3 unconfirmed
      And event 4 waits
      When "e1" unregisters
      Then event 2 waits, because "e2" is busy
      When "e2" confirms event 3
      Then "e2" gets event 2
      And event 4 still waits

    @pgtap:consumer-unregister
    Scenario Outline: The append entry point rejects the unregister events
      When the event writer appends "<event>" through log_insert_with_retry
      Then the call raises SQLSTATE 42501
      And no consumer or queue entry changes

      Examples:
        | event                 |
        | consumer unregistered |
        | event released        |

  Rule: An operator lists the queue by state

    @pgtap:queue-ongoing
    Scenario: The ongoing list holds confirmed work that is not finalized
      Given a consumer has finalized event 1, confirmed events 2 and 3, and not confirmed event 4
      And event 5 waits in another group
      When the operator calls consumer_queue_read_ongoing
      Then it returns events 2 and 3, oldest assignment first
      And each row has its aggregate and its consumer_confirmed_queued_event

    @pgtap:dead-letters
    Scenario: The dead-letter list holds confirmed work whose connection closed before it was finalized
      Given a consumer confirmed event 1 in group "qa-dead-a", and its connection closed
      When the operator calls consumer_queue_read_dead_letters
      Then it returns event 1, with its consumer and its consumer_dead_lettered_queued_event
      And consumer_queue_read_ongoing does not return event 1

    @pgtap:dead-letters
    Scenario: Filter the dead-letter list, and limit its rows
      When the operator calls consumer_queue_read_dead_letters with aggregate_filter, group_filter or consumer_filter
      Then it returns only the rows that match every filter
      And a group_filter such as " QA-Dead-A " matches group "qa-dead-a"
      And an aggregate_filter such as " QA-Dead " matches aggregate "qa-dead"
      And row_limit 0 raises SQLSTATE 22023
      And only reader_consumer_queue can execute it

    @pgtap:dead-letters
    Scenario: The dead-letter list hides handled dead letters, and the handled filter shows them
      Given event 1 is a handled dead letter in group "qa-dead-a", and event 5 an open one in group "qa-dead-c"
      When the operator calls consumer_queue_read_dead_letters with any filters
      Then it does not return event 1
      And it returns event 5 for aggregate_filter "qa-dead"
      When the operator calls it with handled_filter TRUE and group_filter " QA-Dead-A "
      Then it returns event 1, with its consumer and its consumer_handled_queued_event
      And with handled_filter TRUE it returns no open dead letter
      And handled_filter NULL raises SQLSTATE 22023
      And each index of the default list leaves out handled dead letters

    @pgtap:queue-ongoing
    Scenario: The unconfirmed list holds assigned work that is not confirmed
      Given two consumers have events 4 and 5 assigned and not confirmed
      When the operator calls consumer_queue_read_unconfirmed
      Then it returns events 4 and 5, oldest assignment first
      And each row has its latency since the assignment, highest first

    @pgtap:queue-ongoing
    Scenario: The unassigned list holds work without a consumer
      Given events 3 and 5 wait in group "waiting", which has no consumer
      When the operator calls consumer_queue_read_unassigned
      Then it returns events 3 and 5, oldest publication first, with aggregate and consumer_group_name
      And each row has its latency since the publication, highest first

    @pgtap:queue-ongoing
    Scenario: Waiting work is in neither the ongoing nor the unconfirmed list
      Given events wait in group "waiting", which has no consumer
      When the operator calls consumer_queue_read_ongoing and consumer_queue_read_unconfirmed for that group
      Then both return no rows

    @pgtap:queue-ongoing
    Scenario: A confirmation moves work from the unconfirmed list to the ongoing list
      Given a consumer has event 4 assigned and not confirmed
      When it confirms event 4
      Then event 4 is in the ongoing list and not in the unconfirmed list

    @pgtap:queue-ongoing
    Scenario Outline: Filter a list
      When the operator calls <list> with <filters>
      Then it returns only the rows that match every filter
      And a group_filter such as " Billing " matches group "billing"
      And an aggregate_filter such as " Orders " matches aggregate "order"

      Examples:
        | list                            | filters                          |
        | consumer_queue_read_ongoing     | aggregate_filter                   |
        | consumer_queue_read_ongoing     | group_filter and consumer_filter |
        | consumer_queue_read_unconfirmed | aggregate_filter                   |
        | consumer_queue_read_unconfirmed | group_filter and consumer_filter |
        | consumer_queue_read_unassigned  | aggregate_filter                   |
        | consumer_queue_read_unassigned  | group_filter                     |
        | consumer_queue_read_unassigned  | aggregate_filter and group_filter  |
        | consumer_queue_read_ongoing     | consumer_filter                  |
        | consumer_queue_read_ongoing     | aggregate_filter, group_filter and consumer_filter |
        | consumer_queue_read_unconfirmed | consumer_filter                  |
        | consumer_queue_read_ongoing     | group_filter                     |
        | consumer_queue_read_unconfirmed | group_filter                     |

    @pgtap:queue-ongoing
    Scenario: A list call does not change the caller's sort setting
      Given each list sets enable_sort off for its call (RFC 0033)
      When the operator calls a list, also with consumer_filter alone, which sorts
      Then enable_sort in the caller's session is the same as before the call

    @pgtap:queue-ongoing
    Scenario Outline: A row limit keeps the oldest rows
      Given <list> has two rows
      When the operator calls it with row_limit 1
      Then it returns only the first row in its order

      Examples:
        | list                            |
        | consumer_queue_read_ongoing     |
        | consumer_queue_read_unconfirmed |
        | consumer_queue_read_unassigned  |

    @pgtap:queue-ongoing
    Scenario Outline: Reject a row limit outside 1 to 10000
      When the operator calls <list> with row_limit <limit>
      Then the call raises SQLSTATE 22023

      Examples:
        | list                            | limit    |
        | consumer_queue_read_ongoing     | 0        |
        | consumer_queue_read_unconfirmed | 10001    |
        | consumer_queue_read_unassigned  | SQL NULL |

    @pgtap:queue-history
    Scenario: Without a row limit, a list returns at most 100 rows
      Given 101 events wait in a group
      When the operator calls consumer_queue_read_unassigned without row_limit
      Then it returns the 100 oldest events

    @pgtap:queue-ongoing
    Scenario Outline: Only reader_consumer_queue reads the lists
      Then reader_consumer_queue can execute <list>
      And reader_log and writer_log cannot execute it
      And reader_consumer_queue has no SELECT privilege on consumer_queues

      Examples:
        | list                            |
        | consumer_queue_read_ongoing     |
        | consumer_queue_read_unconfirmed |
        | consumer_queue_read_unassigned  |

  Rule: Each operation has a fixed number of plv8 calls

    Each plv8 call keeps memory in its session until the session ends (RFC 0072). A new call in an
    operation makes a long session grow faster.

    @pgtap:plv8-calls
    Scenario Outline: Count the plv8 calls of an operation
      Given a session that has loaded its validators
      When the session does <operation>
      Then the operation has <calls> plv8 calls

      Examples:
        | operation                                | calls |
        | an append                                | 2     |
        | a confirmation that gives the next work  | 4     |
        | a confirmation with no waiting work      | 2     |
        | a finalization                           | 2     |
