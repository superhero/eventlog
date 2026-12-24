Feature: Consumer coordination
  As an event writer
  I want to register consumers and manage consumer group subscriptions through events
  So that groups can receive events and identify their online consumers

  Each scenario starts with an isolated database initialized from the project SQL.
  All scenario connections use non-superuser logins that do not own application objects.
  The event writer inherits writer_log and has no direct table privileges.
  A second event writer login also inherits writer_log, for identity scenarios.
  Additional contracts are registered by appending "contract registered" events to aggregate "system contract".
  A separate test observer has explicit SELECT grants on contract, log, consumer_groups, and consumers.
  It also has an explicit fixture EXECUTE grant on list_consumer_groups_of_event to inspect lookup results.
  Observer permissions are not granted to application writers.
  Appends return a PostgreSQL-generated ID through OUT event_id; SQL CALL uses NULL as the output placeholder.
  Coordination appends use log_insert_with_retry with aggregate "system consumer coordination" and version 1.0.
  Registration uses event "consumer group subscription registered"; removal uses "consumer group subscription removed".
  Consumers use "consumer registered" and "consumer unregistered" with payload {"consumer_group_name", "consumer_id"}.
  Consumers register with consumers_register_with_retry(consumer_group_name) and unregister
  with consumers_unregister_with_retry(consumer_group_name). Each returns the event_id of the
  event that it appends. The append entry point rejects both events. "Registers" below means a call of the register
  entry point, and "unregisters" means a call of the unregister entry point.
  Each event references the connection that appended it (connections.feature). Only the consumer's own
  connection can register, unregister or report progress for it. "Another connection" in a scenario is a
  stand-in connection that the test records, because a test has one connection.
  The register entry point stores the group name as given. The unregister entry point stores it normalized.
  A consumer is a connection in a group: its ID is the connection ID, which the client reads with
  connections_current(). Consumer online and offline times are the timestamps in the event IDs.
  Existing subscriptions and consumers are established through committed coordination events.
  Unless stated otherwise, subscriptions use the version pattern "1.0". The payload version
  is the event version, as "major.minor". Coordination appends use their own contract version 1.0.
  Subscription patterns are ltree patterns (lquery). A contract need not exist when a group subscribes (RFC 0038).
  Removing a missing subscription succeeds without changing other subscriptions.
  Each call runs as its own transaction unless a scenario explicitly opens a transaction.
  Payloads are JSON values, with JSON escape sequences decoded before the call.
  General schema validation is covered in event-contracts.feature and json-schema-validation.feature.
  Failure diagnostics are covered in failure-diagnostics.feature.
  Queue events, consumer progress, and the work that an unregister releases are covered in event-publishing.feature.

  Background:
    Given initialization has registered version 1.0 of both coordination contracts
    And consumer_groups and log contain no rows
    And consumers contains no rows

  Rule: A consumer registered event creates an online member of a group

    @pgtap:consumer-events @pgtap:behavior
    Scenario: Register the connection as a consumer
      When the event writer registers in group " \tBILLING\n "
      Then the call returns an event_id
      And the observer sees exactly one consumer with the writer's connection ID in group "billing"
      And its consumer_online timestamp equals the timestamp in the returned event_id
      And its consumer_offline timestamp is SQL NULL
      And its pg_session_user is the event writer's login
      And the stored "consumer registered" event keeps the group name as given

    @qa:coordination
    Scenario: Register multiple consumers in one group
      When two connections of the event writer register in group "billing"
      Then both consumers belong to group "billing" with consumer_online timestamps and SQL NULL consumer_offline timestamps

    @pgtap:coordination-payloads
    Scenario Outline: Reject an invalid registration
      When the event writer registers in group <consumer_group_name>
      Then the call raises <error>
      And no consumer is registered and no coordination event is stored

      Examples:
        | consumer_group_name | error                                                                    |
        | ""                  | an error: invalid contract                                           |
        | " \t "              | SQLSTATE 23514 with constraint "log_root_not_empty", because the group name is the root |

    @pgtap:consumer-events
    Scenario Outline: The consumer contract requires an event ID as consumer_id
      When a "consumer registered" event with <payload> is validated
      Then validation raises an error: invalid contract

      Examples:
        | payload                                                      |
        | {"consumer_group_name":"billing"}                            |
        | {"consumer_group_name":"billing","consumer_id":"not-an-id"} |

    @pgtap:normalize
    Scenario: Collapse repeated spaces in a group name
      When the event writer registers a consumer in group " QA  Billing "
      Then the consumer belongs to group "qa billing"

    @pgtap:consumer-events
    Scenario: An unregistered consumer registers again on its connection and comes back online
      Given a connection has registered and then unregistered in group "billing"
      When the same connection registers in that group again
      Then the call succeeds
      And the same consumer row is online again with SQL NULL consumer_offline
      And its consumer_online timestamp equals the timestamp in the new event_id

    @pgtap:coordination-payloads
    Scenario: Register again while still online
      Given the event writer's connection is registered online in group "billing"
      When the same connection registers in that group again
      Then the call succeeds
      And its consumer_online timestamp moves to the timestamp in the new event_id

    @pgtap:consumer-events
    Scenario: A connection can register only itself
      When the owner appends "consumer registered" naming another connection's ID as consumer_id
      Then the append raises SQLSTATE 42501 with a message that contains "is not the connection that registers it"

    @qa:coordination
    Scenario: Roll back a consumer registration
      When the event writer begins an explicit transaction
      And registers a consumer for group "billing"
      And rolls back
      Then no consumer is registered and no coordination event remains

  Rule: A consumer unregistered event records when the consumer went offline

    @pgtap:consumer-events @pgtap:consumer-unregister @pgtap:behavior
    Scenario: Unregister one consumer from its group
      Given two consumers are registered online in group "billing"
      And another consumer is registered online in group "shipping"
      When the event writer unregisters the first consumer from group " \tBILLING\n "
      Then the call returns an event_id
      And that consumer remains registered in group "billing"
      And its consumer_offline timestamp equals the timestamp in the returned event_id
      And its consumer_online timestamp remains unchanged
      And the other consumers remain unchanged
      And the stored "consumer unregistered" event names group "billing"

    @pgtap:coordination-payloads
    Scenario: Repeated unregistration is a successful no-op
      Given a consumer is registered offline in group "billing"
      When the event writer unregisters that consumer from that group twice
      Then both calls succeed and both events are stored
      And the same consumer row remains with both timestamps unchanged

    @pgtap:consumer-events
    Scenario: A missing registration is a successful no-op
      Given a consumer is registered online in group "billing"
      When the event writer unregisters that identifier in group "shipping"
      And unregisters an unknown identifier in group "billing"
      Then both calls succeed
      And all consumer rows remain unchanged

    @qa:coordination
    Scenario: Roll back an unregistration
      Given a consumer is registered online in group "billing"
      When the event writer begins an explicit transaction
      And unregisters that consumer
      And rolls back
      Then the consumer retains its original consumer_online timestamp and SQL NULL consumer_offline timestamp

  Rule: The connection that registers a consumer owns it

    @pgtap:consumer-events
    Scenario: The consumer ID is the ID of the connection that registered it
      When the event writer registers in group "billing"
      Then the stored "consumer registered" event references the writer's connection
      And the consumer ID is that connection ID

    @pgtap:consumer-events
    Scenario: Another connection cannot append "consumer unregistered" for a consumer
      Given a consumer is registered online in group "billing" by another connection of the event writer's login
      When the event writer's connection appends "consumer unregistered" for that consumer with log_insert_with_retry
      Then the call raises SQLSTATE 42501
      And the consumer remains online

    @pgtap:consumer-unregister
    Scenario: An administrator unregisters another consumer, and the log shows who did it
      Given consumer "d1" is online in group "qa-unregister"
      When the connection "d2" unregisters "d1" as an administrator
      Then "d1" is offline, and the "consumer unregistered" event references the connection "d2"
      When an administrator calls consumers_unregister_other_with_retry for "d1" again
      Then the call raises SQLSTATE 55000, because "d1" is not online

    @pgtap:consumer-unregister
    Scenario: The administrator entry point unregisters a consumer and releases its work
      Given consumer "d1" is online in group "qa-unregister" and has unconfirmed work
      When the test's connection calls consumers_unregister_other_with_retry for "d1"
      Then the "consumer unregistered" and "event released" events reference the test's connection
      And "d1" is offline
      And the released work goes to consumer "d2" when it registers

    # The administrator entry point checks first without a lock. consumers_unregister checks
    # again under the group lock, which a self unregistration also holds.
    @qa:consumer-unregister
    Scenario: An administrator does not unregister a consumer that unregisters itself at the same time
      Given a consumer is online in group "qa-reassign", and unregisters itself in an open transaction
      When another connection calls consumers_unregister_other_with_retry for the consumer, and waits for the group lock
      And the consumer commits
      Then the call raises SQLSTATE 55000, and the log has one "consumer unregistered" for the two calls

    # The pgTAP test checks the payload, and the probe checks the delivery after the commit.
    @pgtap:consumer-unregister @qa:consumer-unregister
    Scenario: A consumer that another connection unregisters is notified
      Given a consumer listens on its channel and is online in group "qa-reassign"
      When another connection unregisters it with consumers_unregister_other_with_retry, and commits
      Then the consumer gets a JSON object on its channel, not an array
      And the object has "event" "consumer unregistered", the event_id, the group, the consumer ID and the connection_id of the caller
      And a confirmation of its released work raises SQLSTATE 55000

    @pgtap:consumer-unregister @qa:consumer-unregister
    Scenario: A consumer that unregisters itself gets no notification
      Given a consumer listens on its channel and is online in group "qa-reassign"
      When the consumer unregisters itself
      Then the consumer gets no notification

    @qa:coordination
    Scenario: A new connection is a new consumer
      Given a connection registered in group "billing" and then closed without unregistering
      When a new connection of the same login registers in that group
      Then the group has two consumers
      And the registration records "connection closed" for the old consumer, which is offline
      And the unconfirmed work of the old consumer waits again, and goes to the new consumer

    @pgtap:consumer-events @pgtap:coordination-payloads
    Scenario: A consumer is online while its connection is open
      Given the event writer has registered a consumer in group " BILLING "
      When the owner checks consumers_is_online for that consumer in group "billing"
      Then the result is true

    @pgtap:consumer-events
    Scenario: A consumer on another open connection is online
      Given another open connection is registered in group "billing"
      When the owner checks consumers_is_online for that consumer
      Then the result is true

    @pgtap:consumer-events
    Scenario Outline: A consumer is not online in these cases
      Given <case>
      When the owner checks consumers_is_online for that consumer
      Then the result is false

      Examples:
        | case                                                                                    |
        | a consumer's connection no longer exists                                                |
        | a consumer's recorded process ID belongs to a newer connection with another start time |
        | a consumer was unregistered, and its connection is still open                           |
        | no consumer has that ID in that group                                                   |

    @qa:coordination
    Scenario: A consumer whose connection closes is not online
      Given the event writer has registered a consumer in group "billing"
      When the event writer's connection closes
      Then consumers_is_online for that consumer is false
      And the consumer row has SQL NULL consumer_offline until an assignment in one of its groups records the close

    @pgtap:consumer-events
    Scenario: The online check is private, and its owner can see all connections
      Then writer_log and publisher_log cannot execute consumers_is_online
      And the owner of log_administrator.connection_starts, which consumers_is_online calls, has the privileges of pg_read_all_stats

  Rule: An assignment records a closed connection, and recovers its unconfirmed work (RFC 0026, RFC 0057)

    Before each assignment in a group, the check compares the group's online consumers with the
    open connections in pg_stat_activity. A publication, a registration, a confirmation and an
    unregister each assign. A closure found there also assigns in the other groups where that
    connection holds unconfirmed work, when their lock is free (RFC 0027). The pgTAP tests close
    a stand-in connection by moving it to a process ID that is not running. The scenarios of
    this rule use the default recovery mode ACK_RECOVERY, which recovers unconfirmed work up to
    its limit (see the rule of the recovery modes).

    @pgtap:connections-closed
    Scenario: A publication records a closed free consumer, and assigns to an open one
      Given consumer "d0" is free in groups "a" and "b", and its connection closes
      When an event for group "a" is published
      Then one "connection closed" event names the connection of "d0"
      And "d0" is offline in both groups, at the time in that event ID
      And the event goes to an open consumer of group "a"

    @pgtap:connections-closed
    Scenario: A closed consumer keeps its confirmed work, and loses its unconfirmed work in every group
      Given consumer "d0" confirmed an event in group "a", and did not confirm one in group "b"
      When its connection closes and an event for group "a" only is published
      Then an "event recovered" event makes the unconfirmed work wait again in group "b"
      And group "b" gets no queue row for the published event
      And the confirmed work in group "a" stays with "d0"
      And a later assignment in group "b" stores no second release and no second "connection closed"
      And the released work goes to the next free open consumer of group "b"

    @pgtap:connections-closed
    Scenario: A publication to two groups releases the closed consumer's work in both, once
      Given consumer "a1" holds unconfirmed work in groups "c" and "d", and its connection closes
      When an event for both groups is published
      Then each group stores one "event recovered" for that work
      And one "event assigned" gives the work to an open consumer in each group
      And no consumer has two unconfirmed events in a group

    @pgtap:connections-closed
    Scenario: A connection is closed once
      Given a "connection closed" event is stored for a connection
      When the system appends a second "connection closed" event for it
      Then the append raises SQLSTATE 23505

    @pgtap:connections-closed
    Scenario: An earlier unregister time stays
      Given a consumer unregistered from group "a", and is online in group "b"
      When its connection closes and group "b" assigns
      Then its offline time in group "a" is the time of the unregister
      And its offline time in group "b" is the time of the close

    @pgtap:connections-closed
    Scenario Outline: Each call that assigns checks its group
      Given a consumer of group "a" has a closed connection
      When <call> in group "a"
      Then one "connection closed" event names that connection

      Examples:
        | call                        |
        | a connection registers      |
        | a consumer confirms         |
        | a connection unregisters    |

    @pgtap:connections-closed
    Scenario: Open consumers are not touched
      When the checks above run
      Then no open connection has a "connection closed" event
      And the open consumers stay online
      And each "connection closed" event references the connection that found the close

    @pgtap:connections-closed
    Scenario: Only the system records a closed connection
      Then a writer that appends "connection closed" gets SQLSTATE 42501
      And a "connection closed" event without a connection ID fails the contract
      And writer_log cannot execute the check or read connections_closed
      And the owner of log_administrator.connection_starts, which the check calls, has the privileges of pg_read_all_stats

    @pgtap:connections-closed
    Scenario: The closure update reads only the rows of the closed connection
      Given group "churn" has 20000 offline consumers
      When the closure update is planned
      Then the plan reads the index consumers_online or consumers_consumer

    @qa:connections-closed
    Scenario: A connection that starts after the statistics are read is open
      Given a writer's transaction has read pg_stat_activity
      And a new connection then registers in group "snapshot"
      When the writer publishes an event for group "snapshot" in that transaction
      Then no "connection closed" event names the new connection
      And the event goes to the new connection

    @qa:connections-closed
    Scenario: A closure found in one group releases a real connection's work in another
      Given a real connection is a consumer in groups "one" and "two", with work in group "two"
      And the connection closes
      When writer A publishes for group "one" and holds its transaction open
      And writer B publishes for group "two"
      Then writer B waits until writer A commits
      And one "connection closed" event names the connection
      And the work in group "two" waits again, released by writer A's transaction
      And the connection is offline in both groups

    @pgtap:connections-closed
    Scenario: A closed consumer in one quiet group keeps its work until that group assigns
      Given a consumer only of group "d" holds unconfirmed work there
      And its connection closes
      When a publication assigns in group "a"
      Then no "connection closed" event names the connection
      And the work stays with the closed consumer
      When a publication assigns in group "d"
      Then one "connection closed" event names the connection
      And the work waits again

    @qa:group-lock-order
    Scenario: An added group is locked after the listed groups, so publications do not deadlock
      Given a closed connection is a consumer in groups "a" and "z", with work in group "z"
      And writer B holds an open transaction that published for group "c"
      When writer A publishes for groups "a" and "c", and finds the closed connection in group "a"
      And writer B then publishes for group "z"
      Then neither publication fails with a deadlock

    @qa:connections-closed
    Scenario: A busy group is skipped, and keeps the work until its next assignment
      Given a real connection is a consumer in groups "one" and "two", with work in group "two"
      And writer B holds an open transaction that published for group "two"
      When the connection closes and writer A publishes for group "one"
      Then writer A completes without waiting
      And one "connection closed" event names the connection
      And the work stays with the closed connection in group "two"
      And after writer B commits, the next assignment in group "two" releases it

    @qa:connections-closed
    Scenario: An old snapshot that misses a recorded closure fails with 40001 (ADR C02)
      Given a real connection is a consumer in groups "one" and "two", and closes
      And writer B starts a REPEATABLE READ transaction and reads
      When writer A publishes for group "two", and records the closure
      And writer B publishes for group "one"
      Then writer B fails with SQLSTATE 40001, not with a unique violation
      And the retry of writer B in a new transaction records no second closure

  Rule: The connection watcher finds a closed consumer in a quiet group (RFC 0057)

    The system job "connection watcher" starts a run each minute. The run loops until second 59
    of the minute, with a round at a short interval. Each round finds the groups whose online or
    draining consumers have a closed connection, or that hold unconfirmed work of a closed
    connection, and runs the assignment in each, in name order. Each group is one transaction.
    The integration run pauses the job and stops its run. Its probe of real connections runs the
    watcher for a short time.

    @pgtap:connection-watcher
    Scenario: The job starts the watcher each minute, with the interval of its rounds
      Then the job "connection watcher" has the schedule "* * * * *" and runs connections_watch with an interval of 1 second
      And connections_watch takes the interval and an optional run time, and without a run time it ends at second 59 of its minute
      And an interval of zero is refused with SQLSTATE 22023
      And connections_watch is not SECURITY DEFINER, so it can commit, and no client role can run it

    @pgtap:connection-watcher
    Scenario: An idle run appends nothing, and does not record its connection
      Given a new session that has appended nothing, so its connection is not recorded
      When the watcher runs in it, and finds no group
      Then the connection of the session is still not recorded
      And later, with each consumer connection open, a run finds no group, and the log has no new event

    @pgtap:connection-watcher
    Scenario: A run recovers the work of a closed consumer in a quiet group
      Given consumer "e1" holds unconfirmed work in group "w", and consumer "e2" is online there
      When the connection of "e1" closes, and no event or registration follows in group "w"
      And the watcher runs
      Then one "connection closed" and one "event recovered" are stored
      And the work goes to "e2" as attempt 2

    @pgtap:connection-watcher
    Scenario: With NO_RECOVERY, a run makes the work a dead letter
      Given consumer "e3" holds unconfirmed work in a group with NO_RECOVERY
      When its connection closes and the watcher runs
      Then the work is a dead letter of "e3"

    @pgtap:connection-watcher
    Scenario: Each group is its own transaction
      Given a closed consumer is in groups "w" and "w-none"
      Then the watcher finds both groups, in name order
      And a run in a transaction block fails with SQLSTATE 2D000 before the second group

    @qa:connections-closed
    Scenario: A run of the watcher recovers the work of a real closed connection
      Given a real connection holds unconfirmed work in a quiet group, and another consumer is online
      When a run of the watcher of 4 seconds starts, and the connection closes during it
      Then the work goes to the other consumer within about one interval, without a new event or registration
      And the closure is stored once
      And the run lasts 4 seconds

  Rule: A closure dead-letters confirmed work that is not finalized (RFC 0029)

    Nobody knows what happened to confirmed work whose connection closed before it was finalized.
    What to do with it depends on the domain, so the log records it as a dead letter, and does not
    assign it again. This is the default recovery mode ACK_RECOVERY. DLQ_RECOVERY recovers the
    work instead (see the next rule).

    @pgtap:dead-letters
    Scenario: A closure dead-letters only the confirmed, unfinished work of the connection
      Given a consumer in groups "qa-dead-a" and "qa-dead-b" confirmed event 1 in both, and finalized it in "qa-dead-b"
      And it holds event 2 unconfirmed in both groups
      When its connection closes and a publication assigns in both groups
      Then one "event dead-lettered" event names event 1, group "qa-dead-a" and the consumer
      And the dead letter keeps its consumer
      And event 2 is recovered in both groups, and finalized work is unchanged
      When a later publication assigns again
      Then no further "event dead-lettered" event is appended

    @pgtap:dead-letters
    Scenario: A consumer that unregistered, then closed, has its confirmed work dead-lettered
      Given a consumer in group "qa-dead-c" confirmed event 5, and then unregistered
      When its connection closes and a publication assigns in group "qa-dead-c"
      Then event 5 is a dead letter in group "qa-dead-c"

    @qa:dead-letter-lock
    Scenario: A closure dead-letters work only in the group that found it
      Given a closed connection is a consumer in groups "a" and "z", with confirmed work in group "a"
      And writer B holds the lock of group "a"
      When writer A publishes for group "z" only
      Then writer A does not wait for group "a"
      And the work in group "a" is not dead-lettered yet
      When a publication assigns in group "a"
      Then the work in group "a" is dead-lettered

    @pgtap:dead-letters
    Scenario: Only the system dead-letters work
      Then a writer that appends "event dead-lettered" gets SQLSTATE 42501
      And an "event dead-lettered" event for work that another consumer holds raises SQLSTATE 55000
      And an "event dead-lettered" event without the group and the consumer fails the contract

  Rule: The recovery mode of a subscription decides what a closure does with unfinished work (RFC 0057)

    A subscription has a recovery mode and a recovery limit. The registration event can give
    them as "recovery_mode" and "recovery_limit". A closure gives work back to its group with an
    "event recovered" event with {"event_id", "consumer_group_name", "consumer_id"}. The work
    waits in its place in the event order, with no consumer and no confirmation, and its
    recovery count goes up by 1. After the limit of recoveries, or when the mode does not
    recover the work, the closure appends "event dead-lettered". The scenarios use stand-in
    connections, as in the rule of closed connections.

    | Mode         | Unconfirmed work      | Confirmed, unfinished work |
    | NO_RECOVERY  | dead letter           | dead letter                |
    | ACK_RECOVERY | recovered up to limit | dead letter                |
    | DLQ_RECOVERY | recovered up to limit | recovered up to limit      |

    Confirmed work that has a deadline is never recovered: its side effect can have started,
    and recovered work would expire as work that never started (RFC 0035). It becomes a dead
    letter at the closure, also with DLQ_RECOVERY and before its deadline.

    @pgtap:recovery-modes @pgtap:admin-reads
    Scenario: A subscription without a mode or a limit gets ACK_RECOVERY and 3
      When the event writer registers a subscription without "recovery_mode" and "recovery_limit"
      Then the subscription has recovery mode ACK_RECOVERY and recovery limit 3
      And structure_read_subscriptions returns the recovery mode and the limit of each subscription

    @pgtap:recovery-modes
    Scenario Outline: Reject an invalid recovery mode or limit
      When the event writer registers a subscription with <property>
      Then the call raises an error: invalid contract
      And no subscription row is inserted

      Examples:
        | property                         |
        | "recovery_mode": "ack_recovery"  |
        | "recovery_limit": 0              |

    @pgtap:recovery-modes
    Scenario: Each mode decides for the work of a closed connection
      Given groups "qa-rec-ack" (default), "qa-rec-no" (NO_RECOVERY) and "qa-rec-dlq" (DLQ_RECOVERY, limit 1) get each event
      And consumer "c1" confirmed event 1 in each group, and holds event 3 unconfirmed in each group
      When the connection of "c1" closes and a publication assigns in the three groups
      Then event 1 is a dead letter in "qa-rec-ack" and "qa-rec-no", and recovered in "qa-rec-dlq"
      And event 3 is recovered in "qa-rec-ack" and "qa-rec-dlq", and a dead letter in "qa-rec-no"
      And each recovered row has no consumer, no confirmation, and a recovery count of 1
      And each group appends its decisions as events, the confirmed work first

    @pgtap:recovery-modes
    Scenario: Unconfirmed work becomes a dead letter with NO_RECOVERY
      Given event 3 became a dead letter in "qa-rec-no" without a confirmation
      Then consumer_queue_read_dead_letters lists it, with a SQL NULL consumer_confirmed_queued_event
      And consumer_queue_read_unconfirmed does not list it
      And statistics_read_dead_letters counts it

    @pgtap:recovery-modes
    Scenario: Recovered work keeps its place, and a free consumer gets it
      Given event 1 was recovered in "qa-rec-dlq", before the waiting event 3
      When consumer "c2" confirms its work in "qa-rec-dlq"
      Then one "event assigned" gives event 1 to "c2" in "qa-rec-dlq"
      And the recovery count of event 1 stays 1

    @pgtap:recovery-modes
    Scenario: After the last recovery, the work becomes a dead letter
      Given the recovery limit of "qa-rec-dlq" is 1
      And "c2" confirmed recovered event 1, and holds recovered event 3 unconfirmed
      When the connection of "c2" closes and a publication assigns in the group
      Then events 1 and 3 are dead letters in "qa-rec-dlq", with "c2" as their consumer

    @pgtap:recovery-modes
    Scenario: DLQ_RECOVERY dead-letters confirmed work that has a deadline
      Given group "qa-rec-late" has a DLQ_RECOVERY subscription
      And consumer "e3" confirmed event 20, with a deadline in one hour, and event 21, without a deadline
      When the connection of "e3" closes before the deadline, and a consumer registers in the group
      Then event 20 is a dead letter in "qa-rec-late", with "e3" as its consumer
      And event 21 is recovered, and the new consumer gets it

    @pgtap:recovery-modes
    Scenario: Several subscriptions of a group match an event
      Given group "qa-rec-mixed" has a DLQ_RECOVERY subscription with limit 5 and a NO_RECOVERY subscription with limit 7 that both match the event
      And group "qa-rec-limits" has an ACK_RECOVERY subscription with limit 4 and a DLQ_RECOVERY subscription with limit 2 that both match it
      Then the work of "qa-rec-mixed" has mode NO_RECOVERY and limit 5
      And the work of "qa-rec-limits" has mode ACK_RECOVERY and limit 2
      And the work of a group without a matching subscription has ACK_RECOVERY and limit 3
      And PUBLIC cannot call the lookup

    @pgtap:recovery-modes
    Scenario: A replay gives the same recoveries
      Given the history of the scenarios above
      When the events are inserted again in event_id order
      Then the queue rows, with their recovery counts and dead letters, are the same
      And the consumers, with their draining state, are the same
      And the replay appends no event

    @pgtap:recovery-modes
    Scenario: Only the system recovers work
      Then a writer that appends "event recovered" gets SQLSTATE 42501

  Rule: A service or an administrator marks a dead letter as handled (RFC 0029, RFC 0051)

    What the handler did with the work depends on its domain. The log records only that it is
    handled. The handler calls consumers_handle_dead_letter_with_retry(consumer_group_name, event_id)
    on any connection: a consumer of the group, or another connection such as the admin portal.
    It appends "dead letter handled" with {"event_id", "consumer_group_name"}, and the event
    references the handler's connection, so the log shows who handled it.

    @pgtap:dead-letters @qa:dead-letter-lock
    Scenario: An online consumer of the group handles a dead letter
      Given event 1 is a dead letter in group "qa-dead-a"
      And another connection is an online consumer of group "qa-dead-a"
      When that consumer handles event 1 in group " QA-Dead-A "
      Then one "dead letter handled" event names event 1 and the group, and references that connection
      And event 1 has a consumer_handled_queued_event, the time of that event ID
      And the dead-letter list does not return event 1

    @pgtap:dead-letters
    Scenario Outline: A dead letter is handled once, in its group
      Given event 1 is a dead letter in group "qa-dead-a", and event 5 in group "qa-dead-c"
      When <handler> handles <work>
      Then the call raises SQLSTATE <sqlstate>
      And no "dead letter handled" event is stored by that call

      Examples:
        | handler                                          | work                                                | sqlstate |
        | a consumer of group "qa-dead-a"                  | its unconfirmed event 2                             | 55000    |
        | a consumer of group "qa-dead-a"                  | event 1 again, after it handled it                  | 55000    |
        | a consumer of groups "qa-dead-a" and "qa-dead-b" | event 1 in group "qa-dead-b", where it is finalized | 55000    |

    @pgtap:dead-letters
    Scenario: A connection that is not a consumer of the group handles a dead letter
      Given event 5 is a dead letter in group "qa-dead-c"
      When a connection that is not a consumer of group "qa-dead-c" handles event 5
      Then the "dead letter handled" event references that connection
      And the dead-letter list does not return event 5

    @pgtap:dead-letters
    Scenario: Only the handle entry point appends dead letter handled
      Then a writer that appends "dead letter handled" through log_insert_with_retry gets SQLSTATE 42501
      And a "dead letter handled" event without the group fails the contract

  Rule: Consumers change their state only through the consumer entry points

    @pgtap:queue-waiting @pgtap:consumer-unregister
    Scenario Outline: The append entry point rejects a consumer event
      When the event writer appends "<event>" through log_insert_with_retry
      Then the call raises SQLSTATE 42501
      And no consumer changes

      Examples:
        | event                 |
        | consumer registered   |
        | consumer unregistered |

    @pgtap:queue-waiting @pgtap:consumer-unregister
    Scenario Outline: Writers and publishers call the consumer entry points
      Then writer_log and publisher_log can execute <routine>
      And reader_consumer_queue cannot execute it
      And writer_log cannot execute the helper procedure that <routine> calls

      Examples:
        | routine                                   |
        | consumers_register_with_retry   |
        | consumers_confirm_with_retry    |
        | consumers_unregister_with_retry |

  Rule: Coordination events declare their payload contracts

    @pgtap:coordination-payloads
    Scenario Outline: Initialize each coordination contract
      Then the observer finds an object schema for "<event>" requiring all these properties:
        | property            | type    | minimum |
        | consumer_group_name | string  | 1       |
        | aggregate             | string  | 1       |
        | event               | string  | 1       |
        | version             | string  | 1       |
      And that schema rejects additional properties

      Examples:
        | event                             |
        | consumer group subscription registered |
        | consumer group subscription removed    |

    @pgtap:coordination-payloads
    Scenario Outline: Initialize each consumer contract
      Then the observer finds an object schema for "<event>" requiring a nonempty string consumer_group_name and an event ID string consumer_id
      And that schema rejects additional properties

      Examples:
        | event            |
        | consumer registered   |
        | consumer unregistered |

  Rule: A valid registration event creates its subscription (RFC 0038)

    A subscription has an ltree pattern (lquery) for the aggregate and one for the event. A name
    is matched as a path: each space is a dot, so "order created" is the path "order.created".

    @pgtap:behavior @qa:write-api
    Scenario: Register a subscription
      When the event writer appends a registration with
        {"consumer_group_name":"billing","aggregate":"order","event":"order.created","version":"1.0"}
      Then one subscription has group "billing", aggregate pattern "order", event pattern "order.created" and version 1.0

    @pgtap:subscription-versions @pgtap:normalize
    Scenario: Normalize the group and both patterns
      When the event writer registers group " QA  Billing ", aggregate pattern " QA  Spacing " and event pattern " Order  Created "
      Then the subscription has group "qa billing", aggregate pattern "qa.spacing" and event pattern "order.created"
      And the stored event keeps the payload as it was appended

    @pgtap:subscription-versions
    Scenario Outline: Match names as paths
      Given contracts for aggregate "qa-version-filter", events "created" and "created later", version 1.0
      And group "<group>" subscribes with aggregate pattern "<aggregate>" and event pattern "<event>", version 1.0
      Then the groups of "created" include "<group>": <created>
      And the groups of "created later" include "<group>": <later>

      Examples:
        | group    | aggregate           | event           | created | later |
        | billing  | qa-version-filter | created         | yes     | no    |
        | below    | qa-version-filter | created.*       | yes     | yes   |
        | one-word | qa-version-filter | created.*{1}    | no      | yes   |
        | either   | qa-version-filter | created\|deleted | yes     | no    |
        | prefix   | qa-version*       | created         | yes     | no    |
        | spaced   | qa-version-filter | created later   | no      | yes   |

    @pgtap:subscription-versions
    Scenario: Match the version as a path
      Given contracts for aggregate "qa-version-filter", event "created", versions 1.0, 2.0 and 2.1
      And group "major-two" subscribes with version pattern "2.*"
      And group "billing" subscribes with version pattern "2.0"
      Then version 2.1 routes to "major-two" only
      And version 1.0 routes to neither group

    @pgtap:subscription-versions
    Scenario: Reject an invalid pattern
      When the event writer attempts to register the event pattern "created["
      Then the call fails, and no event or subscription is inserted

  Rule: Validate coordination payloads before changing subscriptions

    @pgtap:coordination-payloads
    Scenario Outline: Reject an incomplete coordination payload
      Given the event writer has committed {"consumer_group_name":"billing","aggregate":"order","event":"created","version":"1.0"} as a registration
      When the event writer attempts to append {"aggregate":"order","event":"created","version":"1.0"} as a <operation>
      Then the call fails with an invalid contract error
      And no coordination event is inserted for that attempt
      And the existing subscription remains unchanged

      Examples:
        | operation    |
        | registration |
        | removal      |

  Rule: Registration preserves the subscription table's restrictions

    @pgtap:coordination-payloads
    Scenario Outline: Reject a value that becomes empty after trimming
      When the event writer attempts to append <payload> as a registration
      Then the call fails with SQLSTATE 23514 and constraint "<constraint>"
      And no event or subscription row is inserted

      Examples:
        | payload                                                                                | constraint                                    |
        | {"consumer_group_name":" \t\r\n ","aggregate":"order","event":"created","version":"1.0"}  | log_root_not_empty, because the group name is the root |
        | {"consumer_group_name":"billing","aggregate":" \t\r\n ","event":"created","version":"1.0"} | consumer_groups_aggregate_pattern_not_empty       |
        | {"consumer_group_name":"billing","aggregate":"order","event":" \t\r\n ","version":"1.0"}    | consumer_groups_event_pattern_not_empty          |

    @pgtap:subscription-versions
    Scenario: Reject a duplicate after normalization without changing the earlier registration
      Given the event writer has committed {"consumer_group_name":"billing","aggregate":"order","event":"created","version":"1.0"} as a registration
      When the event writer attempts to register {"consumer_group_name":" BILLING ","aggregate":" ORDERS ","event":" created ","version":"1.0"}
      Then the call fails with SQLSTATE 23505 and constraint "consumer_groups_pkey"
      And only the earlier registration event and subscription remain stored

  Rule: A removal event deletes only its exact subscription

    @pgtap:behavior @pgtap:subscription-versions
    Scenario: Remove a subscription with the same pattern in another spelling
      Given group "audit" subscribes with aggregate pattern "qa-version-filter" and event pattern "created.*", version 2.0
      When a removal names event pattern "*" for the same group, aggregate and version
      Then the subscription remains
      When a removal names event pattern " CREATED.* "
      Then the subscription and its routes are removed

  Rule: Routes are resolved at registration, not at publication (RFC 0038)

    @pgtap:subscription-versions @pgtap:behavior
    Scenario: A publication finds each matching group once
      Given group "billing" has two subscriptions that both match "placed" in aggregate "qa-orders"
      And group "shipping" has one
      When list_consumer_groups_of_event resolves "qa-orders", "placed", version 1.0
      Then it returns "billing" and "shipping", once each

    @pgtap:subscription-versions
    Scenario: A subscription before its contract
      Given group "future" subscribes with aggregate pattern "qa-future" and event pattern "future.*", version 1.0
      Then "qa-future", "future event", version 1.0 has no group
      When the contract for "qa-future", "future event" is registered
      Then it has the group "future"
      When the contract is removed
      Then its routes are removed

    @pgtap:subscription-versions
    Scenario: System aggregates get no routes
      When group "everything" subscribes with aggregate pattern "*" and event pattern "*", version 1.0
      Then it has routes, and none of them is for a system aggregate

    @qa:coordination
    Scenario: A subscription and a contract registered at once
      Given one transaction registers a subscription, and another registers a contract that it matches
      When both commit
      Then the route exists, as a replay in event order would build it

  Rule: Only designated coordination event keys change subscriptions

    @pgtap:coordination-payloads
    Scenario Outline: Ignore a valid event when either part of its key differs
      Given the event writer has committed {"consumer_group_name":"billing","aggregate":"order","event":"created","version":"1.0"} as a registration
      And the coordination payload contract is registered for "<aggregate>", "<event>", version 1.0
      When the event writer appends {"consumer_group_name":"billing","aggregate":"order","event":"created","version":"1.0"} using that key
      Then the event is committed unchanged
      But the existing subscription remains unchanged and no additional subscription is inserted

      Examples:
        | aggregate                     | event                                  |
        | another coordination aggregate | consumer group subscription registered |
        | another coordination aggregate | consumer group subscription removed    |
        | system consumer coordination  | another coordination event             |

  Rule: A subscription change belongs to its coordination event's transaction

    @qa:coordination
    Scenario Outline: Roll back a subscription change with its coordination event
      Given the subscription for "billing", "order", and "created" is <state>
      When the event writer begins an explicit transaction
      And successfully appends {"consumer_group_name":"billing","aggregate":"order","event":"created","version":"1.0"} as a <operation>
      When the event writer rolls back
      Then the subscription is still <state>
      And no coordination event from that transaction remains stored

      Examples:
        | operation    | state   |
        | registration | absent  |
        | removal      | present |

  Rule: Subscriptions filter explicit positive contract versions

    @pgtap:subscription-versions
    Scenario: The same pattern can subscribe to several versions
      Given billing subscribes to aggregate "order", pattern "created", version 1.0
      When billing registers the same aggregate and pattern with version 2.0
      Then both subscriptions are retained

    @pgtap:subscription-versions
    Scenario: Matching excludes other versions, and returns each group once
      Given billing has overlapping patterns for version 1.0
      And shipping subscribes only to version 2.0
      When list_consumer_groups_of_event resolves the event for version 1.0
      Then billing is returned once and shipping is excluded

    @pgtap:subscription-versions
    Scenario: Remove only the requested version
      Given billing subscribes to the same aggregate and pattern in versions 1.0 and 2.0
      When billing removes version 1.0
      Then version 2.0 remains and queued event history is unchanged

    @pgtap:subscription-versions
    Scenario: Subscribe before contracts exist
      When a group registers a valid pattern and positive version for a future aggregate
      Then registration succeeds before the contract exists

    @pgtap:subscription-versions
    Scenario: Reject a coordination payload without a version
      When a registration payload has no version
      Then schema validation rejects it without changing subscriptions

    @pgtap:subscription-versions
    Scenario: Accept an integer-valued JSON number as the version
      When a registration payload supplies version 2.0
      Then the subscription is stored with version 2

    @pgtap:coordination-payloads
    Scenario Outline: Reject invalid payload versions
      When a coordination payload supplies version <version>
      Then the call raises <error> without changing subscriptions

      Examples:
        | version   | error                                                                   |
        | JSON null | an error: invalid contract                                              |
        | "1"       | SQLSTATE 23514 with constraint "consumer_groups_version_pattern_major_minor" |
        | 0         | an error: invalid contract                                              |
        | -1        | an error: invalid contract                                              |
        | 1.5       | an error: invalid contract                                              |

  Rule: The committed events give the stages of each delivery attempt (issue #24)

    @qa:lifecycle-attempts
    Scenario: A recovery before the confirmation starts a second delivery attempt
      Given consumer A in group "recovered" gets an event and its connection closes with no confirmation
      When consumer B registers in group "recovered", and confirms and finalizes the event
      Then the committed events give 2 assignments, 1 confirmation and 1 finalization
      And attempt 1 of consumer A ends as recovered, with no confirmation
      And attempt 2 of consumer B holds the confirmation and the finalization, and starts at its "event assigned"
      And the recoveries of the queued event are 1

    @qa:lifecycle-attempts
    Scenario: A release before the confirmation starts a second delivery attempt
      Given consumer A in group "released" gets an event, and consumer B registers in the group
      When consumer A unregisters before its confirmation, and consumer B confirms and finalizes the event
      Then the committed events give 2 assignments, 1 confirmation and 1 finalization
      And attempt 1 of consumer A ends as released
      And the recoveries of the queued event stay 0

    @qa:lifecycle-attempts
    Scenario: A confirmation with no finalization counts no finalization
      Given a consumer in group "unfinished" gets an event
      When the consumer confirms the event and does not finalize it
      Then the committed events give 1 assignment, 1 confirmation and 0 finalizations
      And no interval ends at a finalization, and the attempt is not finalized
      And the report of each group holds only its own events

  Rule: Coordination events are ordered within each consumer group

    @qa:coordination
    Scenario: Events of one group wait for each other
      Given writer A has appended a coordination event for group "billing" and holds its transaction open
      When writer B appends a coordination event for group " BILLING "
      Then writer B waits for the group lock of "billing"
      When writer A commits
      Then writer B completes, and its event_id sorts after writer A's event_id

    @qa:coordination
    Scenario: Events of unrelated groups do not wait for each other
      Given writer A has appended a coordination event for group "billing" and holds its transaction open
      When writer B appends a coordination event for group "shipping"
      Then writer B completes without waiting

