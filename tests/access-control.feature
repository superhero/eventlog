Feature: Access control through permission roles
  As an application operator
  I want to grant application permissions through independent roles
  So that each login gets exactly the capabilities its user needs, without direct grants

  This feature covers the permission roles and application routine grants defined in the project SQL
  and in the lineage events. Thirteen NOLOGIN permission roles exist, each granting one capability (ADR C04):
  writer_log appends events, publisher_log publishes events,
  reader_log reads one event by its ID, reader_consumer_queue reads the consumer queue lists,
  reader_structure reads the contracts, subscriptions and paces, reader_aggregate reads the roots
  and the events of a root, reader_statistics reads the statistics (RFC 0051, admin-reads.feature),
  deriver_log appends structure events, indexer_log schedules concurrent
  index builds (RFC 0031), pacer_consumer_group paces and limiter_consumer_group limits consumer groups, and scheduler_log
  registers schedules (RFC 0035). The last two add to a writer or a publisher, and grant nothing alone.
  writer_profile saves and reads the own profile (RFC 0051, admin-reads.feature).
  writer_setting changes and reads the settings of the system (RFC 0058, system-settings.feature).
  Pacing and schedules are covered in pacing-and-due-work.feature.
  Permission roles are never granted to each other. Each login is granted the roles it needs.
  Contracts, subscriptions and consumers are system events, appended through the append entry point.
  Writers and publishers also call the consumer entry points consumers_register_with_retry,
  consumers_confirm_with_retry, consumers_finalize_with_retry, consumers_unregister_with_retry and
  consumers_handle_dead_letter_with_retry.
  Structure events and deriver_log are covered in structure-from-events.feature.
  Connecting to the database does not itself grant access to application data or routines.
  Each scenario starts with an isolated database and separate login connections.
  All scenario connections use non-superuser logins.
  A separate test observer has explicit SELECT grants on contract and log.
  Application users receive no observer permissions.
  A separate fixture role manager grants and revokes memberships using ADMIN OPTION on the permission roles.
  That non-superuser manager grants the initial memberships and revokes only memberships it granted.
  Every attempted operation runs in autocommit mode unless stated otherwise.
  The public wrappers return event_id on success. A failure is raised with its original SQLSTATE.
  Permission-denied assertions require SQLSTATE 42501, not a validation or argument error.

  Background:
    Given writer_log, publisher_log, reader_log, reader_consumer_queue, reader_aggregate,
      reader_statistics, reader_structure, deriver_log, indexer_log, limiter_consumer_group,
      pacer_consumer_group, scheduler_log, writer_profile and writer_setting are NOLOGIN permission roles
    And no permission role is a member of another permission role
    And these ordinary LOGIN INHERIT users exist with no direct application grants:
      | user          | permission roles                                                 |
      | acl_none      | none                                                             |
      | acl_writer    | writer_log                                              |
      | acl_publisher | publisher_log                                           |
      | acl_reader    | reader_log                                              |
      | acl_combined  | writer_log, publisher_log, reader_log |
    And none of those users is a superuser, owns application objects, or has CREATEROLE or CREATEDB
    And a "contract registered" event has registered {"type":"integer"} for "order", "created", version 1.0

  @pgtap:event-read
  Scenario: Permission roles are not members of each other
    Then no permission role is a member of another

  @pgtap:event-read @pgtap:behavior @pgtap:queue-waiting @pgtap:consumer-unregister @pgtap:queue-ongoing @pgtap:dead-letters @pgtap:derived-behavior @pgtap:admin-reads @pgtap:login-profiles
  Scenario: Each permission role can execute only the entry points of its capability
    Then the roles have these EXECUTE permissions:
      | routine                                             | role                   | allowed |
      | event_read                                          | reader_log    | yes     |
      | event_read                                          | writer_log    | no      |
      | event_read                                          | publisher_log | no      |
      | log_insert_with_retry           | reader_log    | no      |
      | log_insert_and_queue_with_retry | reader_log    | no      |
      | log_insert_and_queue_with_retry | publisher_log | yes     |
      | log_insert_and_queue_with_retry | writer_log    | no      |
      | consumers_register_with_retry             | writer_log    | yes     |
      | consumers_register_with_retry             | publisher_log | yes     |
      | consumers_confirm_with_retry              | writer_log    | yes     |
      | consumers_confirm_with_retry              | publisher_log | yes     |
      | consumers_confirm_with_retry              | reader_consumer_queue  | no      |
      | consumers_unregister_with_retry           | writer_log    | yes     |
      | consumers_unregister_with_retry           | publisher_log | yes     |
      | consumers_unregister_with_retry           | reader_consumer_queue  | no      |
      | consumers_unregister_other_with_retry     | writer_log    | yes     |
      | consumers_unregister_other_with_retry     | publisher_log | yes     |
      | consumers_unregister_other_with_retry     | reader_consumer_queue  | no      |
      | consumers_handle_dead_letter_with_retry   | writer_log    | yes     |
      | consumers_handle_dead_letter_with_retry   | publisher_log | yes     |
      | consumers_handle_dead_letter_with_retry   | reader_consumer_queue  | no      |
      | consumer_queue_read_ongoing                         | reader_consumer_queue  | yes     |
      | consumer_queue_read_ongoing                         | reader_log    | no      |
      | consumer_queue_read_ongoing                         | writer_log    | no      |
      | consumer_queue_read_unconfirmed                     | reader_consumer_queue  | yes     |
      | consumer_queue_read_unconfirmed                     | reader_log    | no      |
      | consumer_queue_read_unconfirmed                     | writer_log    | no      |
      | consumer_queue_read_unassigned                      | reader_consumer_queue  | yes     |
      | consumer_queue_read_unassigned                      | reader_log    | no      |
      | consumer_queue_read_unassigned                      | writer_log    | no      |
      | consumer_queue_read_dead_letters                    | reader_consumer_queue  | yes     |
      | consumer_queue_read_dead_letters                    | writer_log    | no      |
      | consumer_queue_read_dead_letters                    | publisher_log | no      |
      | concurrent_indexes_schedule_with_retry    | indexer_log   | yes     |
      | concurrent_indexes_schedule_with_retry    | writer_log    | no      |
      | concurrent_indexes_schedule_with_retry    | deriver_log   | no      |
      | structure_read_contracts                  | reader_structure      | yes     |
      | structure_read_contracts                  | reader_log            | no      |
      | consumer_queue_read_consumers             | reader_consumer_queue | yes     |
      | consumer_queue_read_consumers             | reader_structure      | no      |
      | aggregate_read_roots                      | reader_aggregate      | yes     |
      | aggregate_read_events                     | reader_aggregate      | yes     |
      | aggregate_read_events                     | reader_log            | no      |
      | statistics_read_events                    | reader_statistics     | yes     |
      | statistics_read_events                    | reader_aggregate      | no      |
      | login_profiles_save_with_retry            | writer_profile        | yes     |
      | login_profiles_save_with_retry            | writer_log            | no      |
      | login_profiles_save_with_retry            | reader_log            | no      |
      | login_profiles_read                       | writer_profile        | yes     |
      | login_profiles_read                       | reader_log            | no      |

  @pgtap:behavior @pgtap:event-read @pgtap:queue-ongoing
  Scenario: Permission roles cannot bypass the entry points
    Then writer_log cannot INSERT into log
    And reader_log cannot SELECT from log
    And reader_consumer_queue cannot SELECT from consumer_queues

  @qa:write-api
  Scenario: Writers and publishers cannot call the private procedures
    Given I connect with writer_log or publisher_log
    When I call log_insert or log_insert_and_queue
    Then the call raises SQLSTATE 42501

  @pgtap:role-capabilities
  Scenario: A user without a permission role cannot invoke any entry point
    Given I connect as acl_none
    When I append a "contract registered" event to aggregate "system contract" for "order", "amended" with {"type":"integer"}
    Then permission is denied
    When I call log_insert_with_retry for "order", root "123", "created", version 1.0 with 123
    Then permission is denied
    When I call log_insert_and_queue_with_retry for "order", root "123", "created", version 1.0 with 123
    Then permission is denied
    When I call event_read with any event ID
    Then permission is denied
    And no contract row or event row is added

  @qa:write-api @qa:role-logins
  Scenario: A writer can append domain and system events but cannot publish or read
    Given I connect as acl_writer
    When I append a "contract registered" event to aggregate "system contract" for "order", "amended" with {"type":"integer"}
    Then the call succeeds and returns an event ID
    And the test observer confirms the contract "order", "amended", version 1.0 was stored
    When I call log_insert_with_retry for "order", root "123", "amended", version 1.0 with 123
    Then the call succeeds and returns an event ID
    When I call log_insert_and_queue_with_retry for "order", root "123", "amended", version 1.0 with 123
    Then permission is denied
    When I call event_read with the returned identifier
    Then permission is denied

  @qa:write-api @qa:role-logins
  Scenario: A publisher can publish and append system events but cannot append domain events
    Given I connect as acl_publisher
    When I append a "contract registered" event to aggregate "system contract" for "order", "amended" with {"type":"integer"}
    Then the call succeeds and returns an event ID
    When I call log_insert_with_retry for "order", root "123", "created", version 1.0 with 123
    Then the call raises SQLSTATE 42501
    And no event row is added
    When I call log_insert_and_queue_with_retry for "order", root "123", "created", version 1.0 with 123
    Then the call succeeds and returns an event ID
    When I call event_read with the returned identifier
    Then permission is denied

  @pgtap:system-aggregates
  Scenario Outline: Only the system changes system contracts, and no one publishes system events
    Given no event uses the contract of "connection closed"
    When <role> calls <call>
    Then the call raises SQLSTATE 42501
    And the system contracts are unchanged

    Examples:
      | role                   | call                                                                                |
      | writer_log    | the append entry point with "contract registered" for aggregate "system consumer coordination" |
      | writer_log    | the append entry point with "contract removed" for aggregate " system Connection "            |
      | publisher_log | the publish entry point with "connection closed", aggregate "system connection"             |
      | publisher_log | the publish entry point with "event released", aggregate "system consumer coordination"      |
      | publisher_log | the publish entry point with "event dead-lettered", aggregate "system consumer coordination" |
      | publisher_log | the publish entry point with "contract removed", aggregate "system contract"              |
      | publisher_log | the publish entry point with "function created", aggregate "system derived behavior"        |
      | publisher_log | the append entry point with "contract registered" for aggregate "system connection"           |

  @pgtap:system-aggregates
  Scenario: Clients write the events of their own aggregates
    When writer_log registers a contract for aggregate "qa-system-aggregates" through the append entry point
    Then the call succeeds
    When publisher_log publishes an event of aggregate "qa-system-aggregates"
    Then the call succeeds

  @pgtap:system-aggregates
  Scenario: The word "system" starts only system aggregates
    When writer_log registers a contract for aggregate "System Foo"
    Then the call fails with SQLSTATE 42501
    When writer_log appends an event of aggregate "system foo"
    Then the call fails with SQLSTATE 42501
    When a group subscribes with aggregate pattern "system.*"
    Then the subscription gets no route, because system aggregates get no routes

  @pgtap:event-read @qa:write-api
  Scenario: A reader can read one event by its ID but cannot write
    Given an event "order", root "123", "created", version 1.0 with 123 was appended by another login
    And I connect as acl_reader
    When I call event_read with that event's identifier
    Then exactly one row is returned with the stored aggregate, root, event, version, body and pg_session_user
    When I call event_read with an unknown identifier
    Then no rows are returned
    When I call log_insert_with_retry for "order", root "123", "created", version 1.0 with 123
    Then permission is denied
    When I call log_insert_and_queue_with_retry for "order", root "123", "created", version 1.0 with 123
    Then permission is denied

  @pgtap:role-capabilities
  Scenario: A user with all three roles combines their capabilities
    Given I connect as acl_combined
    When I append a "contract registered" event to aggregate "system contract" for "order", "amended" with {"type":"string"}
    Then the call succeeds and returns an event ID
    When I call event_read with that identifier
    Then the returned event body contains "version": "1.0"
    When I call log_insert_with_retry for "order", root "123", "amended", version 1.0 with "changed"
    Then the call succeeds and returns an event ID
    When I call log_insert_and_queue_with_retry for "order", root "123", "amended", version 1.0 with "published"
    Then the call succeeds and returns an event ID
    And no operation requires SET ROLE or a direct grant to acl_combined

  @pgtap:role-capabilities
  Scenario Outline: Role membership never grants direct access to application tables
    Given I connect as <user>
    When I attempt each operation below against contract, log, consumer_groups, consumer_queues, and consumers:
      | operation                     |
      | SELECT                        |
      | INSERT with valid column data |
      | UPDATE an existing row        |
      | DELETE an existing row        |
      | TRUNCATE                      |
    Then every operation is denied for every table
    And no application row is changed by those attempts

    Examples:
      | user          |
      | acl_none      |
      | acl_writer    |
      | acl_publisher |
      | acl_reader    |
      | acl_combined  |

  @pgtap:role-capabilities
  Scenario Outline: Each login receives only the routine permissions of its roles
    Given I connect as <user>
    Then its effective EXECUTE permissions are:
      | routine                                             | allowed   |
      | log_insert_with_retry           | <append>  |
      | log_insert                                | no        |
      | log_insert_and_queue_with_retry | <publish> |
      | log_insert_and_queue                      | no        |
      | event_read                                          | <read>    |
      | consumers_register_with_retry             | <append>  |
      | consumers_confirm_with_retry              | <append>  |
      | consumers_unregister_with_retry           | <append>  |
      | consumers_unregister_other_with_retry     | <append>  |
      | consumers_handle_dead_letter_with_retry   | <append>  |
      | connections_identify                      | <append>  |
      | consumer_queue_read_groups                | <append>  |
      | log_insert_and_queue_due_with_retry       | <publish> |
      | log_insert_batch_with_retry               | <append>  |
      | log_insert_and_queue_batch_with_retry     | <publish> |
      | log_insert_and_queue_due_batch_with_retry | <publish> |
      | connections_current                       | <current> |
      | consumers_register                                  | no        |
      | consumers_confirm                                   | no        |
      | consumers_unregister                                | no        |
      | consumer_queue_read_ongoing                         | no        |
      | consumer_queue_read_unconfirmed                     | no        |
      | consumer_queue_read_unassigned                      | no        |
      | contract_validate                              | no        |
      | contract_next_version                          | no        |
      | consumer_queues_select_consumer                     | no        |
      | consumer_group_lock                                 | no        |
      | list_consumer_groups_of_event                       | no        |
      | normalize_lowercased_text                           | no        |
      | contract_allocate_version                      | no        |
      | aggregate_is_system                             | no        |
    And no other application routine has an EXECUTE grant available to that login

    Examples:
      | user          | append | publish | read | current |
      | acl_none      | no     | no      | no   | no      |
      | acl_writer    | yes    | no      | no   | yes     |
      | acl_publisher | yes    | yes     | no   | yes     |
      | acl_reader    | no     | no      | yes  | yes     |
      | acl_combined  | yes    | yes     | yes  | yes     |

  @qa:write-api @qa:role-logins
  Scenario Outline: Authorized entry points raise the original error
    Given I connect as <user>
    When I perform the authorized operation <operation> with invalid input
    Then the procedure raises the validation error
    And the test observer confirms no contract or event row was inserted by that attempt

    Examples:
      | user          | operation                                                                                   |
      | acl_writer    | a "contract registered" append with schema {"type":"not-a-type"}                              |
      | acl_writer    | log_insert_with_retry with "invalid" against the integer schema         |
      | acl_publisher | a "contract registered" append with schema {"type":"not-a-type"}                              |
      | acl_publisher | log_insert_and_queue_with_retry with "invalid" against the integer schema |
      | acl_combined  | log_insert_with_retry with "invalid" against the integer schema         |

  @pgtap:role-capabilities @qa:role-logins
  Scenario: Revoking one role removes only that role's permissions
    Given acl_combined has successfully appended, published and read an event
    When the fixture role manager revokes publisher_log from acl_combined and commits
    And acl_combined starts a new transaction on its existing connection
    Then it cannot execute log_insert_and_queue_with_retry
    But it can still append a valid event through log_insert_with_retry
    And it can still call event_read
    When the fixture role manager also revokes writer_log and reader_log from acl_combined and commits
    And acl_combined starts a new transaction on its existing connection
    Then it cannot execute any public entry point
    And it still cannot access any application table directly

  # The owner (RFC 0049). make check-integration runs the setup as a stand-in for the RDS main
  # user: not a superuser, with CREATEROLE, CREATEDB, pg_monitor, and the
  # owner of the database. Only sql/1-extensions.sql runs as the superuser.
  @pgtap:owner @qa:write-api
  Scenario: The owner owns each object, and has no right outside this database
    Given the administrator ran the setup, and created each object of the system as owner_log
    Then owner_log owns each table, index, sequence, view and routine of the system, each validator, and the schema of the validators
    And each pg_cron job runs as owner_log
    And owner_log is not a superuser, and has no CREATEROLE, CREATEDB, BYPASSRLS or REPLICATION
    And owner_log has no CREATE on the database, so it cannot create a schema or an extension
    And owner_log can log in, because pg_cron runs its jobs as owner_log
    But no client can log in as owner_log: it has no password, a connection limit of 0, and an expired login
    And a login as owner_log fails, also after a password was set
    And the administrator can switch to owner_log, but does not inherit its rights
    And owner_log cannot schedule a job in another database
    And owner_log does not have the privileges of pg_read_all_stats, so it cannot read the query text of other sessions
    And only owner_log can call log_administrator.connection_starts, which has a fixed search_path, and owner_log cannot create objects in its schema
    And owner_log reads the start time of the connections of other logins only through log_administrator.connection_starts
    And owner_log is not a member of a permission role

  @pgtap:owner
  Scenario Outline: A structure event cannot give a deriver more rights than the owner has
    When a deriver appends "function created" with the definition "<definition>"
    Then the append fails with SQLSTATE 42501
    And no role "qa_escalated" exists

    Examples:
      | definition                                |
      | CREATE ROLE qa_escalated SUPERUSER        |
      | ALTER ROLE owner_log CREATEROLE           |
      | ALTER TABLE schedules OWNER TO writer_log |
      | GRANT writer_log TO owner_log             |
      | GRANT owner_log TO writer_log             |
      | GRANT pg_signal_backend TO owner_log      |
      | CREATE SCHEMA qa_escalation               |
      | CREATE EXTENSION pgcrypto                 |
      | ALTER DATABASE <this> SET work_mem        |

  @pgtap:owner
  Scenario Outline: A structure event cannot switch back to the setup administrator
    Given the setup administrator switched to owner_log with SET ROLE, as the setup does
    When the setup administrator inserts "function created" with the definition "<definition>"
    Then the insert fails with SQLSTATE 42501, because the trigger is SECURITY DEFINER

    Examples:
      | definition    |
      | RESET ROLE    |
      | SET ROLE NONE |

  # The index builder schedules the definitions of derivers, so only its pg_cron job, the only
  # session of owner_log, runs it.
  @pgtap:owner
  Scenario: The setup administrator cannot run the index builder
    Given the setup administrator switched to owner_log with SET ROLE
    When it calls concurrent_indexes_build
    Then the call fails with SQLSTATE 42501, because the session user is not owner_log

  # The index builder gives the definition of each item of its group to pg_cron, which runs it
  # as owner_log. So the group "index builder" is reserved for the system. Without this, a
  # login with publisher_log could run any SQL as owner_log (RFC 0031, RFC 0057 R2).
  @pgtap:index-builder-group
  Scenario Outline: A client cannot register a subscription or a consumer of the group index builder
    Given a login with <role>
    When it calls <entry point> for the consumer group "<name>"
    Then the call fails with SQLSTATE 42501, also for another case or more spaces, and nothing is appended

    Examples:
      | role          | entry point                                          | name           |
      | writer_log    | log_insert_with_retry, subscription registered       | Index  Builder |
      | publisher_log | log_insert_with_retry, subscription registered       | index builder  |
      | writer_log    | log_insert_batch_with_retry, subscription registered | index builder  |
      | publisher_log | consumers_register_with_retry                        | INDEX builder  |
      | writer_log    | consumers_register_with_retry                        | index builder  |

  @pgtap:index-builder-group
  Scenario: The index builder runs only index builds
    # A dead letter does not come back to the group, and the dead-letter list shows it.
    Given work of another event is queued for the group "index builder"
    When the index builder runs
    Then the work becomes an unconfirmed dead letter
    And the builder gives no job to pg_cron for it
