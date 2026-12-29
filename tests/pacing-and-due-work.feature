Feature: Pacing and due work
  As the operator of a consumer group
  I want a group to get no more than a set amount of work in a time range, and work to start
  at a set time
  So that a consumer, or a service behind it, is not overloaded, and scheduled work runs on time

  A pace is a sliding window: a paced group gets at most "events" assignments in any
  "seconds" (RFC 0035). A due time is the earliest time work may be assigned, and a deadline
  the latest. A step assigns paced and due work when the clock allows it, and expires work
  after its deadline. The step is private to the owner, and a test gives it a clock.

  Rule: The pacing and due work events declare their payload contracts

    @pgtap:pacing
    Scenario: A pace has a group, a number of events and a number of seconds
      Then "consumer group paced" requires consumer_group_name, events and seconds
      And events is a whole number from 1 to 1000, and seconds a whole number from 1
      And "consumer group unpaced" takes only consumer_group_name

    @pgtap:due-work
    Scenario: Queued work has an optional due time and deadline, in UTC
      Then "event queued" takes an optional due_at and deadline_at, in UTC
      And it rejects a time with another offset, and any other property

    @pgtap:due-work
    Scenario: Expiry and schedule events declare their contracts
      Then "event expired" requires event_id and consumer_group_name
      And "schedule registered" requires schedule_name, aggregate, event, version, body, due_at and interval_seconds, with an optional deadline_seconds
      And "schedule removed" requires schedule_name
      And "schedule run" requires schedule_event_id, event_id and due_at

    @pgtap:due-work
    Scenario Outline: Only the system appends a clock decision
      When the event writer appends "<event>" through log_insert_with_retry
      Then the call raises SQLSTATE 42501

      Examples:
        | event         |
        | event expired |
        | schedule run  |

  Rule: A paced group keeps the times of its last assignments

    @pgtap:pacing
    Scenario: A pace starts with an empty window
      When the writer appends "consumer group paced" for group " QA-Paced ", 2 events in 60 seconds
      Then consumer_group_paces has the group "qa-paced", 2, 60 and no times
      And a group that is not paced has no row

    @pgtap:pacing
    Scenario: Each assignment adds its time to the window
      Given group "qa-paced" is paced at 2 events
      When "event queued" lists no consumer for the group
      Then the window does not change
      When "event queued" lists a consumer for the group, and then "event assigned" names the group
      Then the window holds the times of their event IDs, oldest first
      When a third assignment is recorded
      Then the window holds only the last 2 times

    @pgtap:pacing
    Scenario: A new pace replaces the old one
      Given the window of group "qa-paced" holds two times
      When the writer appends "consumer group paced" for the group with 1 event, and then with 3 events
      Then the row has the last pace, and only the newest time

    @pgtap:pacing
    Scenario: Only pacers pace a group
      Then a writer or a publisher without pacer_consumer_group gets SQLSTATE 42501 for "consumer group paced" and "consumer group unpaced"
      And a writer or a publisher with pacer_consumer_group paces and unpaces a group through log_insert_with_retry
      And pacer_consumer_group and scheduler_log alone cannot execute log_insert_with_retry or log_insert_and_queue_with_retry

    @pgtap:pacing
    Scenario: A pace is removed with consumer group unpaced
      When the writer appends "consumer group unpaced" for group " QA-PACED"
      Then the group has no row
      And unpacing a group that is not paced succeeds and changes nothing
      And a rollback of "consumer group paced" leaves no row

    @pgtap:pacer
    Scenario: An unpace assigns the waiting work of the group at once
      Given group "qa-pacer-paced" has a full window, waiting work and a free consumer
      When a pacer appends "consumer group unpaced" for the group
      Then the group has no pace
      And the waiting work is assigned in the same call, not at a later publication or pacer round

  Rule: A paced group gets at most its pace of assignments in any window

    @pgtap:pacing
    Scenario: A publication counts its own choice
      Given group "qa-window" is paced at 2 events in 60 seconds, with 5 free consumers
      When 3 events are published
      Then the first 2 are assigned at once
      And the third waits, and its "event queued" lists no consumer

    @pgtap:pacing
    Scenario: The step assigns waiting work when the window allows it
      Given the window of group "qa-window" is full
      When the step runs with the current clock
      Then nothing is assigned
      When the step runs with a clock 61 seconds later
      Then the waiting work is assigned, and recorded as "event assigned"
      And the step without a clock raises SQLSTATE 22004

    @pgtap:pacing
    Scenario: A released assignment stays in the window
      Given the window of group "qa-window" is full
      When a consumer unregisters and its work is released
      Then the released work waits
      When the step runs with a clock 61 seconds later
      Then the released work is assigned

    @pgtap:pacing
    Scenario: One step assigns at most the pace, oldest publication first
      Given the window of group "qa-window" is full, 3 consumers are free and 3 events wait
      Then confirmations and publications assign nothing
      When the step runs with a clock 61 seconds later
      Then the 2 oldest events are assigned, and the third waits

    @qa:pace-snapshot
    Scenario: An old snapshot does not assign above the pace
      Given group "qa-pace-rr" is paced at 1 event in 3600 seconds, with 2 free consumers
      And publisher B starts a REPEATABLE READ transaction and takes its snapshot
      When publisher A publishes, and its event is assigned
      And publisher B publishes in its transaction
      Then publisher B's call raises SQLSTATE 40001
      When publisher B retries in a new transaction
      Then its event waits, and the group has one assignment

  Rule: Due work is assigned by the step after its due time

    @pgtap:due-work
    Scenario: Due work is never assigned when it is published
      Given group "qa-due" has a free consumer, and the session time zone is "Asia/Tokyo"
      When the publisher publishes an event due 1 minute ago with log_insert_and_queue_due_with_retry
      Then the event is not assigned
      And its "event queued" has due_at in UTC, no deadline_at and no consumer_ids
      And its queue row has the due time

    @pgtap:due-work
    Scenario: Only the step assigns due work
      Given due work whose time has passed waits in group "qa-due"
      When an event without a due time is published, and a consumer registers
      Then the event without a due time is assigned at once, and the due work still waits
      When the step runs with the current clock
      Then the due work is assigned, and work due in 1 hour waits
      When the step runs with a clock 90 minutes later
      Then the work due in 1 hour is assigned

    @pgtap:due-work
    Scenario: The step assigns the older due work before newer work within the pace
      Given group "qa-due-paced" is paced at 1 event in 60 seconds, and its window is full
      And due work whose time has passed waits, and newer work without a due time waits
      When the step runs with a clock 61 seconds later
      Then the older due work is assigned, and the newer work waits

    @pgtap:due-work
    Scenario: One step assigns many due rows in the order of their due times
      Given group "qa-due-many" has 4 free consumers and room for 4 assignments
      And 4 due rows whose time has passed, in a due-time order that differs from the event order, between 2 waiting rows published after each due time
      When the step runs with the current clock
      Then the 4 due rows are assigned, earliest due time first
      And the 2 rows without a due time wait

    @pgtap:due-work
    Scenario: The step takes the work that became assignable first
      Given group "qa-due-merge" has 3 free consumers and room for 3 assignments
      And row A due 2 minutes ago, row W without a due time, row B due in 10 minutes and row C due in 5 minutes
      When the step runs with a clock 30 minutes later
      Then A, W and C are assigned, because W counts with the time of its event
      And B waits

    @pgtap:due-work
    Scenario: Two due rows with the same due time are assigned in event order
      Given group "qa-due-tie" has 1 free consumer and room for 1 assignment
      And 2 due rows with the same due time, whose time has passed
      When the step runs with a clock 61 seconds later
      Then the row with the lower event ID is assigned, and the other waits

    @pgtap:due-work
    Scenario: The step reads the next due batch when a full batch is used up
      Given the assignment reads due rows in batches of 2 instead of 100, in the test's transaction only
      And group "qa-due-refill" has 5 free consumers and room for 5 assignments
      And 6 due rows, 2 whose time has passed and 4 that become due before the clock of the step, a waiting row between them, and a row that is not due
      When the step runs with a clock 10 minutes later
      Then the 2 oldest due rows, the waiting row and the next 2 due rows are assigned, in the order in which they became assignable, from two batches
      And the 2 newest due rows and the row that is not due wait
      And the step appends one "event assigned" for each of the 5 choices

    @pgtap:assignment-plans
    Scenario: The assignment and the step read the index built for each query
      Given group "qa-plans-busy" has 95 % of the queue: 18000 assigned rows, 2000 rows due tomorrow, 5 rows whose due time has passed, and no waiting row
      And nine quiet groups, and group "qa-plans-late" with work past its deadline
      When each query of the assignment, the step and the pacer's group list is planned for each group, with its values and generic
      Then the live and the step's waiting queries read consumer_queues_waiting
      And the step's due query reads consumer_queues_due in its order, with no sort
      And with a backlog of 20000 due rows, the step's due query takes only 100 rows from the index
      And with the statistics of a drained queue, the step's due query still reads consumer_queues_due with no sort
      And the step's expiry query and the pacer's deadline query read consumer_queues_deadline, and the pacer's due query consumer_queues_due
      And no plan sorts otherwise, and no plan removes a row

    @pgtap:due-work
    Scenario: The unassigned list shows waiting due work with its times
      Given due work whose time has passed, and work due in 1 hour, wait in group "qa-due"
      Then the unassigned list shows both, with consumer_due_queued_event and consumer_deadline_queued_event

    @pgtap:due-work
    Scenario Outline: Reject a due time or deadline that cannot be met
      When the publisher publishes due work with <times>
      Then the call raises SQLSTATE 22023

      Examples:
        | times                         |
        | no due time                   |
        | a due time of infinity        |
        | a deadline at the due time    |

    @pgtap:due-work
    Scenario: A due time is never published to a system aggregate
      When the publisher publishes due work to aggregate "system consumer coordination"
      Then the call raises SQLSTATE 42501
      And "event queued" with a due time and consumer_ids raises SQLSTATE 22023

  Rule: Unassigned work expires at its deadline

    @pgtap:due-work
    Scenario: The step expires unassigned work past its deadline
      Given due work with a deadline in 1 minute waits, and every consumer is busy
      When the step runs with the current clock
      Then the work does not expire
      When the step runs with a clock 2 minutes later
      Then one "event expired" names the event and group "qa-due"
      And consumer_expired_queued_event is the recorded time of the event expired
      And the work leaves the unassigned list

    @pgtap:due-work
    Scenario: Work past its deadline is never assigned
      Given work without a due time, with a deadline 1 minute ago, waits in group "qa-due-late"
      When a consumer registers in the group
      Then the work is not assigned
      When the step runs with the current clock
      Then the work expires

    @pgtap:due-work
    Scenario: The expired list shows expired work
      Given work in group "qa-due" expired
      Then consumer_queue_read_expired shows it, with its due time and deadline
      And it filters by a normalized aggregate and group

    @pgtap:due-work
    Scenario: Expiry and assignment exclude each other
      Then a second "event expired" for the same work raises SQLSTATE 55000
      And "event expired" for assigned work raises SQLSTATE 55000
      And "event assigned" for expired work raises SQLSTATE 55000

    @pgtap:due-work
    Scenario: Only publishers publish due work, and only readers read expired work
      Then publisher_log can execute log_insert_and_queue_due_with_retry, and writer_log and reader_consumer_queue cannot
      And reader_consumer_queue can execute consumer_queue_read_expired, and writer_log and publisher_log cannot
      And no role can execute log_insert_and_queue_due or consumer_queues_step

    @qa:pace-snapshot
    Scenario: Committed due work expires after its deadline
      Given due work in group "qa-pace-rr" with a deadline 1 second after its due time
      When the step runs with a clock 2 hours later
      Then the expired list shows it

  Rule: One system job steps the groups that need it

    @pgtap:pacer
    Scenario: The pacer job keeps one run active
      Then pg_cron has the job "pacer", active, which runs "CALL consumer_queues_pace ()" at an interval of 1 second
      And the pacer loops with no end, runs each due schedule and steps each listed group with clock_timestamp()
      And it sleeps only after a round that appended no event
      And a call inside a transaction raises SQLSTATE 2D000, because the pacer commits between steps

    @pgtap:pacer
    Scenario: The pacer steps only the groups that need it
      Given group "qa-pacer-paced" is paced at 1 event in 60 seconds, with a full window and waiting work
      And unpaced group "qa-pacer-unpaced" has waiting work and no consumer
      And group "qa-pacer-due" has work due in 1 hour, and group "qa-pacer-late" work with a deadline in 2 hours
      Then the list of groups to step at the current clock has none of them
      And at a clock 61 seconds later it has only "qa-pacer-paced"
      And at a clock 3 hours later it has "qa-pacer-due", "qa-pacer-late" and "qa-pacer-paced", in name order

    @pgtap:pacer
    Scenario: The pacer is private
      Then no role can execute consumer_queues_pace, consumer_queues_step_groups, consumer_queues_pace_pause or consumer_queues_pace_sleep

    @pgtap:pacer
    Scenario Outline: The pacer sleeps until the next time that can give it work
      Given a round of the pacer started 1 ms ago and appended no event
      And <time> is in <before>
      Then the pacer sleeps <sleep>

      Examples:
        | time                                           | before     | sleep  |
        | the due time of waiting work                   | 10 minutes | 100 ms |
        | the due time of waiting work                   | 40 ms      | 40 ms  |
        | the deadline of waiting work                   | 40 ms      | 40 ms  |
        | the release of a slot of a full window         | 40 ms      | 40 ms  |
        | the next run of a schedule                     | 40 ms      | 40 ms  |

    @pgtap:pacer
    Scenario: A time that passed is a reason to wake up only once
      Given the due time of waiting work passed 5 ms ago
      Then the pacer sleeps 10 ms after a round that started before it
      And 100 ms after a round that started after it

    @pgtap:pacer
    Scenario: The pause after a failure doubles up to a limit
      Then the pause after failure 1 to 9 is 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 10, 10 and 10 seconds
      And a failed schedule and a failed group get the same pause

    @qa:pacer
    Scenario: The pacer job assigns committed due work
      Given group "qa-pacer-live" has a free consumer
      When the publisher commits work due now
      Then the running pacer job assigns it to the consumer, within 75 seconds
      And its "event assigned" comes from the job's own connection, as the owner
      And pg_stat_activity shows the running job, with its command and its start time
      And no run of the pacer job failed

    @qa:pacer
    Scenario: A new run of the pacer starts soon after a run that ends early
      Given a run of the pacer job is active
      When its server process is stopped
      Then a new run is active within 10 seconds

    @qa:pacer
    Scenario: The pacer starts again when its procedure is replaced
      Given a run of the pacer job is active
      When the procedure consumer_queues_pace is replaced
      Then the run ends, and a new run with the new definition is active within 10 seconds

    @qa:pacer
    Scenario: The pacer job runs the missed runs of a schedule
      Given the consumer of group "qa-pacer-live" holds unconfirmed work
      When the publisher registers schedule "qa-pacer-live", due 150 minutes ago, each hour, with a deadline of 60 seconds
      Then the running pacer job appends three "schedule run" events, one hour apart, in order, from its own connection
      And each published run expires after its deadline
      When the publisher removes the schedule
      Then the schedule is deleted, and the three runs stay

    @qa:pacer
    Scenario: The pacer makes missed runs with no sleep between them
      When the publisher registers a schedule that missed 100 runs
      Then the running pacer job makes them in less than 9.9 seconds, the time of 99 sleeps of 100 ms

    @qa:pacer
    Scenario: The pacer sleeps while due work has no consumer
      Given paced group "qa-pacer-alone" has work due now and no consumer
      Then the pacer still steps the group in each round
      And it sleeps after each round, so it makes at most 60 rounds in 3 seconds

    @qa:pacer-back-off
    Scenario: A failing group is logged at an interval, not at each try
      Given group "qa-pacer-backoff" has due work, and another connection holds its group lock
      When the owner runs the pacer for 36 seconds with a lock timeout of 20 ms
      Then the server log gets one warning for the group, with SQLSTATE 55P03
      And the session of the run gets the same warning, one time
      And the session of the run gets one message of the level DEBUG for each failed try, with its number, the time of its start, the time of its failure and the earliest time of the next try
      And the pauses are 0.2 s, doubled after each failure, at most 10 s
      And from try 2, no try starts before the end of the pause before it
      And from try 2, each try fails less than 0.5 s after the end of the pause before it
      And the pacer tries the group 9 times

    @qa:pacer-failing-schedule
    Scenario: A failing schedule is logged at an interval, not at each try
      Given schedule "qa-pacer-failing" is due, and another connection holds its schedule lock
      When the owner runs the pacer with a lock timeout of 20 ms until try 7 of the schedule
      Then the server log gets one warning for the schedule, with SQLSTATE 55P03
      And the session of the run gets the same warning, one time
      And the session of the run gets one message of the level DEBUG for each failed try, with its number, the time of its start, the time of its failure and the earliest time of the next try
      And the pauses are 0.2 s, doubled after each failure, at most 10 s
      And from try 2, no try starts before the end of the pause before it
      And no "schedule run" is appended

  Rule: A replay applies the stored clock decisions

    @pgtap:pacing-replay
    Scenario: A paced and scheduled history replays to the same queue
      Given a history in which group "qa-replay-paced" is paced at 2 events in 3600 seconds
      And the step assigned due work and work after the window, and expired work past its deadline
      And schedule "qa-replay" ran its three missed runs
      When the history's events and rows are removed, and its stored events are inserted again in event_id order
      Then the queue rows, the pace window and the schedule are the same as before
      And no event is appended: no run, assignment or expiry is decided again

  Rule: A schedule publishes a stored event at its due time, and again after each interval

    @pgtap:schedules
    Scenario: A schedule registers without running
      When the writer appends "schedule registered" for " QA-Daily ", aggregate " QA-Schedule", event "Created", due 150 minutes ago, each hour, with a deadline of 600 seconds
      Then schedules has "qa-daily" with the normalized aggregate and event, the body, and the next run at its due time
      And the schedule keeps its registration event
      And nothing is published, and no job is created
      And a run without a clock raises SQLSTATE 22004

    @pgtap:schedules
    Scenario: A run publishes the stored event and "schedule run"
      Given schedule "qa-daily" is due
      When the run is called with the current clock
      Then the stored event is published, and queued at the run's due time with the deadline 600 seconds after it
      And "schedule run" names the registration, the published event and its due time
      And the next run is due one interval after the run's due time, not after the time it ran

    @pgtap:schedules
    Scenario: Missed runs all run, in order
      Given schedule "qa-daily" missed three runs
      When the run is called three more times with the current clock
      Then the runs are due 150, 90 and 30 minutes ago, in event order, and the next one waits for its time
      And the step expires the runs whose deadline has passed

    @pgtap:schedules
    Scenario: A replay applies stored runs and makes none
      Then "schedule run" for a run that is not the schedule's next raises SQLSTATE 55000
      And "schedule run" that does not name the stored event raises SQLSTATE 55000
      And "schedule run" for a replaced registration raises SQLSTATE 55000

    @pgtap:schedules
    Scenario: A schedule runs only after its due time
      Given schedule "qa-hourly" is due in 1 hour, with no deadline
      When the run is called with the current clock, and with a clock 61 minutes later
      Then only the second call publishes, and its "event queued" has no deadline_at
      And the step with the later clock assigns it to the free consumer

    @pgtap:schedules
    Scenario: A removed schedule stops, and its published runs stay
      When the writer appends "schedule removed" for " QA-Hourly"
      Then the schedule is deleted, and a run 1 day later publishes nothing
      And its published run stays queued
      And removing a schedule that does not exist succeeds

    @pgtap:schedules
    Scenario: A second registration replaces the schedule
      When "schedule registered" names "qa-daily" again, with another body, due time and interval, and no deadline
      Then the schedule has the new values and the new registration event

    @pgtap:schedules
    Scenario Outline: Reject a schedule that cannot run
      When the writer registers a schedule with <problem>
      Then the call raises <error>

      Examples:
        | problem                               | error                  |
        | a contract version that does not exist | "no contract for"      |
        | a body that its contract rejects      | "invalid contract" |
        | an event of a system aggregate          | SQLSTATE 42501         |

    @pgtap:schedules
    Scenario: A contract stays while a schedule uses it
      Given schedule "qa-unused" uses contract "qa-schedule" "unused" 1.0, which no event uses
      When the writer removes the contract
      Then the call raises SQLSTATE 23503

    @pgtap:schedules
    Scenario: Only schedulers that are publishers register and remove schedules
      Then a writer that is not a publisher gets SQLSTATE 42501 for "schedule registered" and "schedule removed"
      And a publisher without scheduler_log, and a writer with it, get SQLSTATE 42501 for "schedule registered"
      And a publisher with scheduler_log registers and removes a schedule through log_insert_with_retry
      And no role can execute schedules_run, schedule_lock or the schedule projections
