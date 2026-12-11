Feature: The structure is built from events
  As the owner of the event store
  I want tables, indexes, triggers and routines to be created and dropped by events
  So that replaying the log rebuilds the structure as well as the state

  See ADR B04 and RFC 0020. Each scenario starts with an isolated database initialized from
  the project SQL: a small kernel, then the lineage events in event_id order.
  Structure events have the aggregate "system derived behavior". Each event body has name, the object's
  name, and definition, one SQL statement that creates or drops exactly that object.
  "function created", "procedure created" and "routine replaced" can also have granted_to, a
  list of roles.
  The events are "table created", "table dropped", "index created", "index dropped",
  "function created", "function dropped", "procedure created", "procedure dropped",
  "trigger created", "trigger dropped" and "routine replaced".
  The definition runs with the owner's rights, so only a login with deriver_log
  appends these events.
  The test observer has explicit SELECT grants on the application tables and reads the catalog.
  Replay order and replay rejections are covered in replay.feature.

  Rule: Each structure event creates or drops the object that it names

    @pgtap:derived-behavior
    Scenario: The lineage builds the structure with events
      Then contract has a contract for each of the 16 "system derived behavior" events
      And the first two "system derived behavior" events, which start the append path, are:
        | event             | name                                  |
        | function created  | aggregate_is_system               |
        | procedure created | contract_reject_supplied_version |
      And each "system derived behavior" event was validated when it was appended, because the kernel creates the validation trigger first

    @pgtap:derived-behavior
    Scenario: Create a table and an index through events
      When the owner appends "table created" with {"name":"qa_derived","definition":"CREATE TABLE qa_derived (n INTEGER)"}
      Then the table qa_derived exists
      When the owner appends "index created" with {"name":"qa_derived_n","definition":"CREATE INDEX qa_derived_n ON qa_derived (n)"}
      Then the index qa_derived_n exists on qa_derived

    @pgtap:derived-behavior
    Scenario: Drop an index and a table through events
      Given the table qa_derived and its index qa_derived_n were created through events
      When the owner appends "index dropped" with {"name":"qa_derived_n","definition":"DROP INDEX qa_derived_n"}
      And the owner appends "table dropped" with {"name":"qa_derived","definition":"DROP TABLE qa_derived"}
      Then the table qa_derived does not exist

    @pgtap:derived-behavior
    Scenario: A created routine is private and granted only to granted_to
      Given the role qa_derived_grantee exists
      When the owner appends "function created" for qa_derived_count, an owner-rights function, with "granted_to": ["qa_derived_grantee"]
      Then PUBLIC cannot execute qa_derived_count
      And qa_derived_grantee can execute qa_derived_count
      And qa_derived_count has the setting search_path=public, pg_temp

    @pgtap:derived-behavior
    Scenario: A replaced routine keeps its grants and takes the settings of its definition
      Given qa_derived_count was created as an owner-rights function granted to qa_derived_grantee
      When the owner appends "routine replaced" for qa_derived_count with a definition that is not owner-rights and no granted_to
      Then qa_derived_grantee can still execute qa_derived_count
      And PUBLIC still cannot execute qa_derived_count
      And qa_derived_count has no settings

    @pgtap:derived-behavior
    Scenario Outline: Reject a definition that does not match its event
      When the owner appends "<event>" with <body>
      Then the call raises <error>

      Examples:
        | event            | body                                                                 | error                          |
        | table created    | {"name":"qa_named","definition":"CREATE TABLE qa_other (n INTEGER)"} | SQLSTATE 42P17                 |
        | function created | {"name":"qa_derived","definition":"SELECT 1"}                        | SQLSTATE 42P17                 |
        | table created    | {"name":"qa_derived","definition":"SELECT 1"}                        | SQLSTATE 42P17                 |
        | routine replaced | {"name":"qa_derived_count","definition":"SELECT 1"}                  | SQLSTATE 42P17                 |
        | routine replaced | {"name":"qa_derived_count","definition":"GRANT EXECUTE ON FUNCTION qa_derived_count () TO qa_derived_grantee"} | SQLSTATE 42P17 |
        | function created | {"name":"qa_derived_count","definition":"CREATE FUNCTION qa_derived_count (n INTEGER) RETURNS BIGINT LANGUAGE sql AS $f$ SELECT 0::BIGINT $f$"} | SQLSTATE 42P17 |
        | table created    | {"name":"qa_derived"}                                                | an error: invalid contract |

    @pgtap:derived-behavior
    Scenario: A trigger can have the name of a trigger on another table
      Given the table qa_derived has the trigger qa_derived_touch, created through an event
      When the owner appends "trigger created" for qa_derived_touch on the table qa_derived_other
      Then the call succeeds, because a trigger name is unique only on one table

    @pgtap:derived-behavior
    Scenario: The structure projection is private
      Then writer_log cannot execute on_derived_behavior

    @pgtap:structure-drops
    Scenario: Drop a routine or a trigger through an event
      Given a function, a procedure and a trigger were created through events
      When the owner appends "function dropped", "procedure dropped" and "trigger dropped" for them
      Then none of the three objects exists

    @pgtap:structure-drops
    Scenario: Reject an object name that is not a plain lowercase identifier
      When the owner appends "table created" with {"name":"QA Derived","definition":"CREATE TABLE \"QA Derived\" (n INTEGER)"}
      Then the call raises an error: invalid contract
      And the table does not exist

  Rule: Only derivers append structure events

    @qa:write-api
    Scenario: Only a deriver appends structure events
      Given logins with only writer_log, only publisher_log and only deriver_log
      When the writer or the publisher calls log_insert_with_retry with a "table created" event
      Then the call raises SQLSTATE 42501
      When the deriver calls log_insert_and_queue_with_retry with a "table created" event
      Then the call raises SQLSTATE 42501
      When the deriver calls log_insert_with_retry with a "table created" event
      Then the call returns an event_id
      And the created table is owned by the owner of the event store

  Rule: Replaying the structure events rebuilds the same catalog

    @qa:replay-structure
    Scenario: A kernel-only database rebuilds the same catalog from the events
      Given a database that has the kernel and no events
      When the "system contract" and "system derived behavior" events of a source database are inserted in event_id order, in one transaction
      Then both databases have the same tables, views and sequences, with the same grants
      And the same columns, constraints, indexes and triggers
      And the same routines, with the same grants, settings and definitions
      And the same contracts and allocated versions
