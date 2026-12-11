Feature: Raise the original error of a failed write
  As a caller of an append or publish entry point
  I want the original PostgreSQL error of a rejected write
  So that I can handle it as any other PostgreSQL error

  This feature specifies how the public wrappers raise failures (ADR B03, RFC 0041).
  The wrappers are log_insert_with_retry (append) and
  log_insert_and_queue_with_retry (publish).
  Contracts are registered by appending "contract registered" to aggregate "system contract", so failed
  registrations are append failures too.
  A failed write raises its original SQLSTATE, message, detail, hint and diagnostic fields.
  The server log is the record. PostgreSQL logs the error and the statement text, with no
  parameter values. The database stores no failure, and the caller gets no failure_id.
  A deadlock or lock timeout is retried before it is raised. The retries are covered in
  event-transactions.feature.
  The wrappers have no error output. Their only output is event_id, for which callers pass NULL.
  Each scenario starts with an isolated database and authorized application logins.
  Calls run in autocommit mode. Explicit transaction behavior is covered in event-transactions.feature.
  All scenario connections use non-superuser logins.
  A separate test observer has explicit SELECT grants on contract and log.
  Controlled diagnostic fixtures are temporary triggers installed in the test database.
  Those triggers raise known errors during inserts without replacing the production write routines.

  @qa:write-api
  Scenario: Raise the original error when a contract registration fails
    Given a writer is connected as diagnostics_writer
    When that user appends "contract registered" to aggregate "system contract" with body {"aggregate":"  ORDERS  ","event":" Created ","schema":{"type":"not-a-type"}}
    Then the call raises the original error: invalid schema
    And no contract row and no event row is inserted by the attempt

  @qa:write-api
  Scenario: Raise the original error when an event fails validation
    Given an integer schema is registered for "order", "created", version 1.0
    And a writer is connected as diagnostics_writer
    When that user calls log_insert_with_retry with "order", root "123", "created", version 1.0, and {"id":"wrong structure"}
    Then the call raises the original error: invalid contract
    And no event row is inserted by the attempt

  @qa:write-api
  Scenario: Raise the original error when a publication fails
    Given an integer schema is registered for "order", "created", version 1.0
    And a publisher is connected as diagnostics_publisher
    When that user calls log_insert_and_queue_with_retry with "order", root "123", "created", version 1.0, and "wrong"
    Then the call raises the original error: invalid contract
    And no event, "event queued" or "event assigned" row is inserted by the attempt

  @pgtap:write-retry @qa:write-api
  Scenario Outline: Raise the original diagnostics
    Given a diagnostic fixture raises SQLSTATE 23514 with message "diagnostic fixture rejected write"
    And its detail is <detail> and its hint is <hint>
    And it supplies constraint, table, schema, column, and datatype diagnostics
    When an authorized caller invokes <routine> with otherwise valid input
    Then the call raises SQLSTATE 23514 with message "diagnostic fixture rejected write"
    And every supplied constraint, table, schema, column, and datatype diagnostic is raised unchanged
    And a supplied detail or hint is raised unchanged, and an absent one is not raised

    Examples:
      | routine                                   | detail           | hint           |
      | log_insert_with_retry           | "fixture detail" | "fixture hint" |
      | log_insert_with_retry           | "fixture detail" | absent         |
      | log_insert_with_retry           | absent           | "fixture hint" |
      | log_insert_with_retry           | absent           | absent         |
      | log_insert_and_queue_with_retry | "fixture detail" | "fixture hint" |
      | log_insert_and_queue_with_retry | absent           | absent         |

  @pgtap:write-retry
  Scenario: Keep no failure in the database
    Then the database has no failure table
    And the dblink extension is not installed
    And no failure_recorder login exists

  @pgtap:log-procedures
  Scenario: Raise an error from a private procedure
    Given an integer schema is registered for "order", "created", version 1.0
    When the table owner appends {} with the private log_insert
    Then the call raises an error: invalid contract
    And no event row is inserted
