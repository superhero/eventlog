Feature: Writer entry points are not affected by the caller's session
  As the owner of the event store
  I want entry points to read and write only the permanent application objects
  So that a writer's session state cannot change what is stored, routed or assigned

  See ADR C02. Each scenario starts with an isolated database initialized from the project SQL.
  Writers use non-superuser logins that inherit writer_log or publisher_log.
  "The event writer publishes" means a login with publisher_log calls the publish entry point.
  A separate observer has SELECT on the permanent application tables and uses the default search path.
  Temporary tables have columns compatible with the application table of the same name.
  Every routine that runs with the owner's rights has search_path set to the application schema,
  then pg_temp. Triggers and functions that such a routine calls use the same path.

  @pgtap:session-isolation
  Scenario: Every owner-rights routine resolves names through a fixed path
    Then every owner-rights routine in schema public has the setting search_path=public, pg_temp
    And the entry points and their helpers are at least 8 owner-rights routines

  @pgtap:session-temp-tables
  Scenario: A temporary queue does not capture published references
    Given a valid contract and a matching consumer group subscription
    And the event writer has a temporary consumer_queues table
    When the event writer publishes a matching event
    Then the observer sees the event and its queue reference in the permanent tables
    And the temporary consumer_queues table is empty

  @qa:write-api
  Scenario: A temporary subscription table does not change routing
    Given a valid contract and a matching subscription for group "permanent"
    And the event writer has a temporary consumer_groups table subscribing group "temporary"
    When the event writer publishes a matching event
    Then the observer sees a permanent queue reference for group "permanent" only

  @pgtap:session-temp-tables
  Scenario: A temporary consumer table does not change assignment
    Given a valid contract, a matching subscription and one online permanent consumer
    And the event writer has a temporary consumers table with a different online consumer
    When the event writer publishes a matching event
    Then the permanent queue reference is assigned to the permanent consumer

  @qa:write-api
  Scenario: A temporary log table does not capture a published event
    Given a valid contract
    And the event writer has a temporary log table
    When the event writer publishes a matching event
    Then the observer sees the event in the permanent log

  @pgtap:session-temp-tables
  Scenario: A temporary schema table does not capture a registration
    Given the writer has a temporary contract table
    When the writer appends a "contract registered" event with a valid contract
    And the writer appends a valid event for it
    Then the observer sees the contract and the event in the permanent tables
    And the temporary contract table is empty

  @pgtap:session-temp-tables
  Scenario: Another schema first in the search path is ignored
    Given a fixture schema caller_workspace with a compatible consumer_queues table
    And the event writer sets search_path to caller_workspace, public
    When the event writer publishes a matching event
    Then its queue reference is stored in the permanent consumer_queues
    And caller_workspace.consumer_queues is empty

  @pgtap:session-isolation
  Scenario: Permission roles cannot create objects in the public schema
    Then writer_log, publisher_log and reader_log have no CREATE privilege on schema public

  @pgtap:session-temp-tables
  Scenario: Writers cannot create objects in the validator schema
    When a writer login tries to create a function in schema contract_validator_functions
    Then the call raises SQLSTATE 42501

  @qa:write-api
  Scenario: The caller's own queries still see its temporary tables
    Given the event writer has a temporary table named log
    And the event writer has published an event
    When the event writer selects from log in its own session
    Then it reads its temporary table, which is empty
