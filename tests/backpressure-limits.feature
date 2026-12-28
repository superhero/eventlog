Feature: Backpressure limits of a consumer group
  As an operator of consumers
  I want limits on the unconfirmed, the ongoing and the unfinished work of a consumer and of its group
  So that slow consumers do not get more work than they can hold

  A queued event is unconfirmed after its assignment, ongoing after its confirmation, and unfinished
  in both states (RFC 0069). "consumer group limited" on aggregate "system consumer coordination" takes
  {"consumer_group_name"} and at least one of "consumer_unconfirmed", "consumer_ongoing",
  "consumer_unfinished", "group_unconfirmed", "group_ongoing" and "group_unfinished", each from 1 to 1000.
  "consumer group unlimited" removes the limits. The projection is consumer_group_limits.
  The unconfirmed and the unfinished limits apply at an assignment, together with the pace. An ongoing
  limit applies at a confirmation. A consumer finalizes through consumers_finalize_with_retry.
  With no limits, each consumer has at most one unconfirmed event, and no other limit applies.

  Rule: The limits are an event of the group

    @pgtap:backpressure-limits
    Scenario: Validate the limits
      Then each limit alone, and all limits together, are valid from 1 to 1000
      And 0, -1, 1001, 1.5, "2", null and true are not valid for any limit
      And an event with no limit, with no group or with an unknown name is not valid

    @pgtap:backpressure-limits @pgtap:admin-reads
    Scenario: A new event replaces all limits
      Given group "qa-shape" has all six limits
      When a limiter appends "consumer group limited" with only "consumer_ongoing" 7
      Then structure_read_limits gives consumer_ongoing 7 and consumer_unconfirmed 1
      And each other limit of the group is null
      When a limiter appends "consumer group unlimited"
      Then the group has no row

    @pgtap:backpressure-limits @pgtap:role-capabilities
    Scenario: Only limiters limit a group
      Then a writer without limiter_consumer_group gets SQLSTATE 42501 for "consumer group limited" and "consumer group unlimited"
      And a writer with limiter_consumer_group limits a group and removes its limits
      And limiter_consumer_group alone cannot execute log_insert_with_retry
      And a limit of the group "index builder" raises SQLSTATE 42501, because its finalizations run no assignment pass

    @pgtap:backpressure-limits
    Scenario: A change of the limits applies at once to waiting work, and takes no work back
      Given a group with group_unfinished 2 has two unfinished events and waiting work
      When a limiter raises group_unfinished to 3
      Then one more event is assigned in the same call
      When a limiter lowers group_unfinished to 1
      Then each assigned event keeps its consumer, and can be confirmed and finalized
      And the group gets no work until it is below the limit
      When a limiter removes the limits
      Then the waiting work goes to the free consumers in the same call

    @pgtap:backpressure-replay
    Scenario: A replay makes no decision again
      Given a history with limits that change, finalizations that assign, and an unregister
      When the stored events are inserted again in event ID order
      Then the queue and the limits are the same, and no event is added

  Rule: Issue 25 - the gate that makes the next event eligible

    @pgtap:backpressure-limits
    Scenario: With no limits, the confirmation of A makes B eligible
      Given one consumer has event A unconfirmed, and event B waits
      When it confirms A
      Then B is assigned, so the consumer has one ongoing and one unconfirmed event
      When it finalizes A
      Then the unconfirmed slot of B stays occupied, and event C waits
      When it confirms B
      Then C is assigned

    @pgtap:backpressure-limits
    Scenario: With one unfinished event, only the finalization of A makes B eligible
      Given a consumer with consumer_unfinished 1 has event A unconfirmed, and event B waits
      When it confirms A
      Then B waits
      When it finalizes A
      Then B is assigned in the same call

    @qa:backpressure-limits
    Scenario: Other sessions see the next assignment when the finalization commits
      Given a consumer finalizes A in a transaction that is open
      Then another session does not see an assignment of B
      When the transaction commits
      Then B is assigned to the consumer
      And a finalization that rolls back assigns nothing

  Rule: Issue 26 - each limit applies alone and together

    @pgtap:backpressure-limits
    Scenario Outline: One limit alone
      Given a group has only the limit "<limit>"
      Then <effect>

      Examples:
        | limit                  | effect                                                                                  |
        | consumer_unconfirmed 2 | each consumer gets two unconfirmed events, and the third waits for a confirmation       |
        | consumer_ongoing 1     | the second confirmation of a consumer is refused, and another consumer can confirm      |
        | consumer_unfinished 2  | a consumer with two ongoing events gets no work, and one finalization frees one slot    |
        | group_unconfirmed 2    | a free third consumer gets work only after a confirmation                               |
        | group_ongoing 1        | the confirmation of another consumer is refused until the first consumer finalizes      |
        | group_unfinished 2     | a confirmation frees no slot, and a finalization assigns one event                      |

    @pgtap:backpressure-limits
    Scenario: All limits together, after each transition
      Given three consumers in each of two groups with all six limits
      And consumer_unconfirmed is 2 in the first group, and 1 in the second
      When 400 random publications, confirmations and finalizations run in each group
      Then after each one no limit is exceeded
      And the unfinished work is the unconfirmed work plus the ongoing work of the log
      And no event waits while a consumer and the group have a free slot

    @pgtap:backpressure-limits
    Scenario: A refused confirmation changes nothing
      Given a consumer with consumer_ongoing 1 has one ongoing and one unconfirmed event
      When it confirms the second event
      Then the call raises SQLSTATE 53400, and appends no event
      And the event stays assigned to the consumer
      And a confirmation that is not possible for another reason keeps its SQLSTATE 55000

    @qa:backpressure-limits
    Scenario Outline: Two publications race for one slot
      Given a group with group_unfinished 1 has two free consumers
      And two transactions publish at the same time, and the second waits for the first
      When the first transaction ends with <end>
      Then one event has the slot, and <result>

      Examples:
        | end      | result                                |
        | COMMIT   | the second event waits                |
        | ROLLBACK | the event of the second gets the slot |

    @qa:backpressure-limits
    Scenario Outline: Two confirmations race for the last ongoing slot
      Given two consumers of a group with group_ongoing 1 each have one unconfirmed event
      And both confirm at the same time, and the second waits for the first
      When the first transaction ends with <end>
      Then <winner> has the slot, and the other confirmation raises SQLSTATE 53400
      And after a finalization, the refused consumer confirms its event one time

      Examples:
        | end      | winner              |
        | COMMIT   | the first consumer  |
        | ROLLBACK | the second consumer |

    @qa:backpressure-limits
    Scenario: One consumer with one ongoing slot does not block itself
      Given a consumer with consumer_ongoing 1 and consumer_unfinished 2 has A ongoing and B unconfirmed
      And its confirmation of B was refused
      When it finalizes A on the same connection, and confirms B again
      Then B is confirmed one time, after the finalization of A in the committed order
      And no publication, registration or new connection comes between them

    @pgtap:backpressure-limits
    Scenario: Each end of an event frees one slot, one time
      Given a full group with group_unfinished, and waiting work
      Then a release after an unregister frees the slot of the unconfirmed event
      And the ongoing work of a consumer that drains keeps its slot until its finalization, which assigns waiting work
      And a recovery frees one slot, and the recovered event is the next to use it
      And a dead letter frees one slot, for one event
      And due work waits for a slot, and a finalization that frees the slot assigns it

    @qa:backpressure-limits
    Scenario: A crash of a consumer frees its slot with no other call in the group
      Given a consumer has the only slot of its group with an ongoing event, and another consumer is free
      When the server process of the first consumer ends
      Then the connection watcher recovers the event, and it goes to the other consumer

    @qa:backpressure-limits
    Scenario: An old snapshot does not exceed a limit
      Given a transaction under REPEATABLE READ has a snapshot from before an assignment in a full group
      When it publishes an event for the group
      Then the call raises SQLSTATE 40001, and its retry leaves the event waiting

    @qa:backpressure-limits
    Scenario: An old snapshot leaves no work waiting with a free slot
      Given a consumer has the only slot of its group with an ongoing event
      And its transaction under REPEATABLE READ has a snapshot from before an event that waits
      When it finalizes the ongoing event
      Then the call raises SQLSTATE 40001, and its retry assigns the event that waits
      Given another transaction under REPEATABLE READ has a snapshot from before a finalization with no waiting work
      When it publishes an event for the group
      Then the call raises SQLSTATE 40001, and its retry assigns the event

    @qa:backpressure-limits
    Scenario: Many consumers and publishers at the same time
      Given 60 events wait in a group with all six limits
      When six consumers register, and work only from their notifications
      And three publishers publish 60 events at the same time
      Then no committed state is above a limit
      And each event is confirmed and finalized one time, with no later publication

  Rule: Issue 26 - the limits and the pace apply together

    @pgtap:backpressure-limits
    Scenario: A free slot does not pass the pace, and an expired window does not pass a limit
      Given a group with group_unfinished 1 is paced at 1 event in 60 seconds, and has waiting work
      When the window expires while the slot is full
      Then no event is assigned
      When the consumer finalizes while the window is full
      Then no event is assigned
      When the step runs after the window, with a free slot
      Then one event is assigned

    @qa:backpressure-limits
    Scenario: A pace of 100 events in each second holds in each window
      Given a group is paced at 100 events in 1 second, and 250 events wait
      When a consumer registers
      Then 100 events are assigned at once, and the others wait for the window
      When three publishers publish 120 events, and two sessions step the group at the same time
      Then assignment i + 100 has a recorded time at least 1 second after assignment i

  Rule: The assignment does not read the whole queue

    @pgtap:queue-plans-after-empty-analyze
    Scenario: A group with limits keeps its index plans
      Given a group with all six limits, and a session that made its plans on an empty queue
      When 40000 rows of history and 10000 waiting rows are added, with no analyze
      Then a publication, a confirmation, a refused confirmation and a finalization read no whole group
      And they read consumer_queues with no sequential scan
