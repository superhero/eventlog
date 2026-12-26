Feature: Reads for the admin portal
  As an administrator of the event log
  I want to read the structure, the roots, the timelines and the statistics of the log
  So that the admin portal can show them without access to the tables

  The admin portal reads through these entry points (RFC 0051). Each read is a function that
  the caller calls with SELECT, and each read has one permission role (ADR C04):
  reader_structure reads the contracts, the subscriptions and the paces. reader_aggregate reads
  the roots of an aggregate and the events of one root. reader_statistics reads the statistics
  of the overview. reader_consumer_queue also reads the online consumers. No role reads a table.
  The aggregate and group arguments are normalized, as the names are (ADR D04). A root is an
  exact instance ID. The days and weeks of the statistics are in UTC, and the last day or week
  is the current one. The statistics count only the domain aggregates, except the log growth,
  which counts all events. The dead-letter list is in event-publishing.feature, and its sort
  is here (RFC 0053).
  "qa-admin" and "qa-admin-b" are domain aggregates. Group "qa-admin-g" has a pace of 5 events
  in 60 seconds.

  Rule: The structure reads show the projections of the structure

    @pgtap:admin-reads
    Scenario: Read the contracts
      Given "qa-admin" has contracts created 1.0, created 1.1 and updated 1.0
      When the administrator calls structure_read_contracts
      Then each contract has its aggregate, event, version, format and schema
      And the contracts are in order of aggregate, event, and numeric major and minor version
      And the system contracts are in the list

    @pgtap:admin-reads
    Scenario: Read the subscriptions, the paces and the limits
      When the administrator calls structure_read_subscriptions, structure_read_paces and structure_read_limits
      Then each subscription has its group and its aggregate, event and version patterns
      And each paced group has its events and its seconds
      And each limited group has its limits, and null for a limit that is not set

  Rule: The consumer read shows only the online consumers

    @pgtap:admin-reads
    Scenario: Read the online consumers of a group
      Given consumer c1 is online in group "qa-admin-g", and consumer c2 is offline
      When the administrator calls consumer_queue_read_consumers with group_filter " QA-Admin-G "
      Then it returns c1, with the time it came online and the login of its connection
      And it does not return c2
      And row_limit 0 raises SQLSTATE 22023

  Rule: The roots and the timeline read the projection aggregates

    The projection aggregates has one row for each event: its aggregate, its root and its
    event ID (RFC 0055). Each aggregate has its own partition, which the registration of the
    first contract of the aggregate creates.

    @pgtap:aggregates
    Scenario: Each event of the log has its row in the projection
      Given the setup appended the system contracts and the lineage
      When a writer appends one event of "qa aggregates", and a batch of two events
      Then the projection aggregates has one row for each event of the log, also for each event of the setup
      And the rows of "qa aggregates" are in the partition of "qa aggregates"

    @pgtap:aggregates
    Scenario: The first contract of an aggregate creates its partition
      When the writer registers the first contract of " QA Aggregates "
      Then the partition of "qa aggregates" exists in the schema aggregate_partitions, and the owner owns it
      And a second contract of "qa aggregates" creates no second partition
      And each system aggregate of the setup has its partition
      And the projection has no default partition

    @pgtap:aggregate-locks
    Scenario: The number of aggregates does not change the locks of a read or an append
      Given the database has 60 other aggregates
      When a session runs each routine that reads the projection 12 times
      Then each routine locks only the partition of its aggregate
      And a session that forces generic plans gets the same locks

    @qa:aggregate-locks
    Scenario: Each connection of the server appends at the same time with many aggregates
      Given the database has 1,000 other aggregates, and the default max_locks_per_transaction
      When a session in each free connection appends 12 idempotent events to its own aggregate
      Then no append fails with "out of shared memory"

    @pgtap:aggregates
    Scenario: A partition stays when the contracts of its aggregate go
      Given the writer registered a contract of "qa aggregates removed"
      When the writer removes that contract
      Then the partition of "qa aggregates removed" stays, because the log keeps the events

    @pgtap:aggregates
    Scenario: A failed registration leaves no partition
      When the writer registers a contract of "qa aggregates broken" with an unusable schema
      Then the call raises an error: invalid schema
      And no partition of "qa aggregates broken" exists

    @pgtap:aggregates
    Scenario: A partition name that another table holds rejects the registration
      Given a table in the schema aggregate_partitions has the partition name of "qa aggregates taken"
      When the writer registers a contract of "qa aggregates taken"
      Then the call raises SQLSTATE 42P07
      And that table stays unchanged

    @pgtap:aggregates
    Scenario: No role reads or changes the projection directly
      Then no role has a privilege on aggregates or on one of its partitions, also not PUBLIC
      And no role can use the schema aggregate_partitions or create in it
      And no role can execute the routines of the projection

    @pgtap:admin-reads
    Scenario: Read the roots of an aggregate, a page at a time
      Given root r1 has events created and updated today, and root r2 has one event yesterday
      When the administrator calls aggregate_read_roots with aggregate "qa-admin"
      Then it returns r1, then r2, in root order
      And each root has its last event, and its created and updated time
      And the roots "r9" and "a0" of "qa-admin-b" come in root order, "a0" first, not in time order
      And descending TRUE with aggregate " QA-Admin " returns r2, then r1
      And row_limit 1 returns r1, and after_root "r1" with row_limit 1 returns r2
      And after_root "r2" with descending TRUE returns r1
      And after_root "r2" returns no rows
      And row_limit 0 and descending NULL each raise SQLSTATE 22023

    @pgtap:admin-reads
    Scenario: Read the timeline of a root
      When the administrator calls aggregate_read_events with aggregate "qa-admin" and root "r1"
      Then it returns the events of r1, oldest first, with their body and recorded time
      And the event that is a dead letter in a group has dead_lettered TRUE
      And root "R1" returns no rows
      And row_limit 0 raises SQLSTATE 22023

  Rule: The statistics count the events and the queues of recent days

    @pgtap:admin-reads
    Scenario: Count the events of each day
      When the administrator calls statistics_read_events with 2 days
      Then each day and aggregate has its events
      And the events that one group or more got, and the ones that two groups or more got
      And the system aggregates and the older days are not in the result

    @pgtap:admin-reads
    Scenario: Count the dead letters of two periods
      When the administrator calls statistics_read_dead_letters with 1 day
      Then each aggregate has its dead letters of today and of yesterday, handled or not

    @pgtap:admin-reads
    Scenario: Measure the time to assignment
      When the administrator calls statistics_read_assignment with 2 days
      Then each aggregate, event and group has the 50th and the 95th percentile in milliseconds
      And the time runs from the event, or from its due time when that is later
      And the 95th percentile of each day is in a list, oldest first, null on a day without assignments
      And the slowest rows come first

    @pgtap:admin-reads
    Scenario: Measure the growth of the log
      When the administrator calls statistics_read_log_growth
      Then each week has its events and the bytes of their rows, from Monday

    @pgtap:pace-peak
    Scenario: Measure the peak of a pace across two seconds
      Given group "qa-peak-burst" has a pace of 100 events in 1 second
      And "event queued" assigns 60 events at 990 ms, and 41 events wait
      When "event assigned" assigns the 41 events at 1,010 ms
      Then statistics_read_paces with 1 day gives the group its pace and a peak of 101
      And a paced group with no assignment in the days has a peak of 0
      And an assignment of yesterday counts only with 2 days

    @pgtap:pace-peak
    Scenario Outline: Leave out the end of the window
      Given two assignments of a group with a pace of 1 second are <apart> apart
      When the administrator calls statistics_read_paces
      Then the peak is <peak>

      Examples:
        | apart        | peak |
        | 999,999 us   | 2    |
        | 1,000,000 us | 1    |

    @pgtap:pace-peak
    Scenario: Count each group of an event with its own pace
      Given "event queued" names a consumer for two groups and null for a third group
      When the administrator calls statistics_read_paces
      Then each of the two groups counts the assignment in the window of its own pace
      And the third group does not count it

    @pgtap:pace-peak
    Scenario: Count each assignment of a queued event
      Given a queued event was assigned, released and assigned again in 60 seconds
      And another queued event was assigned and recovered, and waits
      When the administrator calls statistics_read_paces
      Then the first event counts two times, and the second event one time

    @pgtap:admin-reads
    Scenario Outline: Reject a period out of range
      When the administrator calls <read> with <period>
      Then the call raises SQLSTATE 22023

      Examples:
        | read                       | period   |
        | statistics_read_events     | 0 days   |
        | statistics_read_assignment | 91 days  |
        | statistics_read_log_growth | 53 weeks |

  Rule: The dead-letter list sorts by each column

    @pgtap:admin-reads
    Scenario: Sort the dead letters
      Given the open dead letters of event 2 in group "qa-admin-g" and of event 5 in group "qa-admin-h"
      When the administrator calls consumer_queue_read_dead_letters
      Then each dead letter has its root and its event, oldest first
      And sort_column "dead lettered", "root", "aggregate", "event" or "consumer group" sorts by that column
      And descending TRUE reverses the order, and the event ID is the second key
      And the aggregate, group, consumer and handled filters apply in each order
      And the caller's sort setting does not change
      And sort_column "consumer_id" and descending NULL raise SQLSTATE 22023

  Rule: Each read has the role of its capability

    @pgtap:admin-reads
    Scenario: Only the role of a read can execute it
      Then only reader_structure can execute structure_read_contracts, structure_read_subscriptions, structure_read_paces and structure_read_limits
      And only reader_consumer_queue can execute consumer_queue_read_consumers
      And only reader_aggregate can execute aggregate_read_roots and aggregate_read_events
      And only reader_statistics can execute the five statistics reads
      And no role can execute event_id_lower_bound
      And reader_aggregate, reader_statistics and reader_structure cannot SELECT from a table

  Rule: Each login with writer_profile saves and reads only its own profile

    The profile is the name, the title and the email of a login, for the Profile of the
    admin portal (RFC 0051). Saving and reading the own profile is the capability of
    writer_profile (ADR C04). The login is the session user, and the event "login profile
    saved" on aggregate "system login" has the login as its root. A later save replaces the
    profile. The profiles are private: the aggregate reads refuse "system login".

    @pgtap:login-profiles
    Scenario: A login saves its profile and reads it back
      Given the login "qa_profile_login" has writer_profile
      When it saves the name " Ada Lovelace ", the title "Analyst" and the email "ada@example.com"
      Then login_profiles_read returns its login, "Ada Lovelace", "Analyst" and "ada@example.com"
      And the event "login profile saved" has the root "qa_profile_login"

    @pgtap:login-profiles
    Scenario: A later save replaces the profile, and a refused save changes nothing
      Given the login "qa_profile_login" saved a profile
      When it saves the name "Ada" with an empty title and email
      Then its profile is "Ada" with an empty title and email
      When it saves the email "not an email"
      Then the save fails, and its profile does not change

    @pgtap:login-profiles
    Scenario: Only writer_profile saves a profile, through its entry point, for the session user
      When a writer appends "login profile saved" with log_insert_with_retry
      Then the append fails with SQLSTATE 42501
      When a login without writer_profile saves a profile
      Then the save fails with SQLSTATE 42501
      And a login does not read the profile of another login

    @pgtap:login-profiles
    Scenario: The aggregate reads refuse the private profiles
      When a login with reader_aggregate reads the roots or the timeline of "system login"
      Then the read fails with SQLSTATE 42501
