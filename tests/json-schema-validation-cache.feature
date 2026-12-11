Feature: JSON Schema validation cache
  As a log writer
  I want to reuse registered validator functions
  So that event writes do not query contract or compile validation code

  This feature specifies contract_validate and its session-local Map of JavaScript function references.
  The Map is created on first use. It has no expiry and is never replaced as a whole.
  Cache misses resolve functions with plv8.find_function. Cache hits use the stored references directly.
  The Map needs no expiry because contracts never change: contract rejects UPDATE and direct DELETE,
  a removed version is never allocated again, and the log foreign key rejects events for a removed contract.
  Each scenario uses an isolated database and non-superuser login connections.
  Schema compilation and function creation happen only during registration.
  Function names join "v" and the version, the event and the aggregate with "_", after each part keeps only letters and digits.
  Non-ASCII-alphanumeric characters are removed, then names are shortened to their first 63 characters.
  The first validation of a key in a session runs one plv8.execute call, for the name of the validator
  and the idempotent flag of the contract (RFC 0057).
  A later validation of the key runs none. The exception is the session that created a validator: until
  that transaction ends, each validation under the name runs one transaction status query and caches
  nothing, because a rolled-back version is allocated again under the same name.
  PostgreSQL catalog access and foreign key checks are outside that query count.
  Contracts are registered by appending "contract registered" to aggregate "system contract" with the writer or publisher role.
  The body holds aggregate, event, schema and an optional format. The version is allocated into the stored body.
  Contracts are removed by appending "contract removed" with aggregate, event and version.
  A separate test observer has explicit SELECT grants on contract and log.
  Writers receive no observer permissions.
  Procedure calls run as standalone transactions unless stated otherwise.

  Background:
    Given an integer schema is registered for "order", "created", version 1.0
    And a fresh log writer connection is available

  @qa:validator-cache
  Scenario: Resolve the registered function without a schema lookup on first use
    When the writer appends 1 using "order", "created", version 1.0
    Then the write succeeds through contract_validator_functions.v1_0_created_orders
    And plv8.find_function is called once and its reference is stored in the session Map
    And the Map has no expiry entry
    And the event trigger runs one query, for the name of the validator and the idempotent flag, and no Ajv compilation
    When the writer appends 2 using the same schema in another transaction
    Then the write succeeds using that registered function
    And plv8.find_function is not called again
    And the event trigger still performs no SQL query or Ajv compilation

  @pgtap:validator-lifecycle
  Scenario: Keep generated functions for different versions independent
    Given a string schema is registered for "order", "created", version 2.0
    When the writer appends "new" using "order", "created", version 2.0
    And the writer appends 2 using "order", "created", version 1.0
    Then both writes succeed
    And their registered function names start with v2 and v1 respectively
    And neither registered function replaces the other

  @qa:validator-cache
  Scenario Outline: Resolve different keys to independent registered functions
    Given a string schema is registered for "<aggregate>", "<event>", version <version>
    When the writer appends "other" using "<aggregate>", "<event>", version <version>
    And the writer appends 2 using "order", "created", version 1.0
    Then both writes succeed using distinct registered functions

    Examples:
      | aggregate | event   | version |
      | billing | created | 1       |
      | orders  | amended | 1       |
      | orders  | created | 2       |

  @qa:integration @qa:validator-cache
  Scenario: Load the stored definition in a fresh connection without regenerating code
    Given the writer has successfully appended 1 using "order", "created", version 1.0
    When a second connection appends 2 using that key
    Then the write succeeds using the persisted function definition
    And no schema compilation or function creation occurs
    When the first connection closes and a fresh connection appends 3 using that key
    Then that write also succeeds without schema compilation or function creation

  @qa:restart
  Scenario: Use a persisted validator after a PostgreSQL server restart
    Given a writer has registered an integer schema for "order", "restart" and committed, receiving version 1.0
    And the writer has successfully appended 1 using that schema
    When the test harness restarts PostgreSQL while preserving its database data
    And the writer opens a fresh non-superuser connection
    Then the contract and contract_validator_functions.v1_0_restart_orders remain stored
    And the new writer session has no cached validator references
    When the writer appends 2 using "order", "restart", version 1.0
    Then the write succeeds using the persisted validator
    And the validator reference is loaded into the new session Map
    And no Ajv compilation or function creation occurs
    When the writer appends "invalid" using the same schema
    Then the write fails with a type validation error
    And no event row is inserted by that attempt

  @qa:validator-cache-key
  Scenario: A validator name freed by a removal is not served from another session's cache
    Given the keys "qa-cache-key", "x-y", 1 and "qa-cache-key", "xy", 1 give the same validator name
    And a writer has validated an event for "x-y" in a transaction that rolled back
    When "x-y" is removed and "xy" is registered as a string contract
    Then the writer appends "text" using "qa-cache-key", "xy", version 1.0
    And appending 1 using that key fails with "invalid contract"

  @qa:write-api
  Scenario: Recover from an invalid event without changing the validator
    Given the writer has successfully appended 1 using "order", "created", version 1.0
    When the writer appends "invalid" using the same key
    Then the write fails with a type validation error
    And no event row is inserted by that attempt
    When the writer appends 2 using that key
    Then the write succeeds using the unchanged registered function
    And the event trigger performs no SQL query or Ajv compilation

  @qa:validator-cache
  Scenario: Report a missing function without reading a schema
    When the writer appends 1 using "order", "pending", version 1.0
    Then the call fails because no contract exists for that key
    And no event row is inserted
    And the event trigger runs only the query of the name and the idempotent flag, and reads no schema
    And the missing validator is not cached
    When a writer registers an integer schema for "order", "pending"
    And the writer retries 1 using that key in its original connection
    Then the write succeeds using the newly registered function

  @qa:validator-cache
  Scenario: Keep a generated validator private while making it usable through the write procedure
    When a writer registers {"type":"string","minLength":2} for "order", "label"
    Then contract_validator_functions.v1_0_label_orders is registered as a plv8 function
    And its body contains generated validation code rather than an Ajv compilation call
    And application writers cannot execute it directly
    When the log writer appends "valid" using "order", "label", version 1.0
    Then the write succeeds through log_insert_with_retry

  @qa:validator-cache
  Scenario: Roll back a generated function together with its contract and dependent event
    Given a writer begins a transaction
    And registers an integer schema for "order", "provisional", allocated version 1.0
    And appends 1 using that schema in the same transaction
    When the writer rolls back
    Then neither the contract registered event, the contract, its function, nor the appended event remains stored
    When another connection appends 2 using "order", "provisional", version 1.0
    Then the call fails because no contract exists for that key
    And no event row is inserted

  @qa:validator-cache
  Scenario: Preserve existing functions when an unrelated schema is registered
    Given the writer has successfully appended 1 using "order", "created", version 1.0
    When a writer registers a string schema for "order", "amended"
    And the writer appends 2 using "order", "created", version 1.0
    Then the write succeeds using the unchanged integer validator
    And the event trigger performs no SQL query or Ajv compilation

  @pgtap:validator-lifecycle
  Scenario: Reject direct changes to a registered contract
    Given a non-superuser fixture login has UPDATE, DELETE and SELECT on contract only in this isolated test database
    When that login updates the schema definition for "order", "created", version 1.0
    Then the update fails because contracts cannot be changed
    When that login deletes that contract directly
    Then the deletion fails because contracts are removed only by a contract removed event
    And the contract and contract_validator_functions.v1_0_created_orders remain unchanged

  @pgtap:validator-lifecycle
  Scenario: Remove an unused contract and its generated function together
    Given an unused integer schema is registered for "order", "unused", version 1.0
    When a writer appends "contract removed" for "order", "unused", version 1.0 and commits
    Then neither that contract nor contract_validator_functions.v1_0_unused_orders remains registered
    And the contract removed event remains in the log
    And unrelated contracts and validator functions remain unchanged

  @qa:validator-cache
  Scenario: Restore the contract and generated function when a removal rolls back
    Given an unused integer schema is registered for "order", "unused", version 1.0
    When a writer begins a transaction and appends "contract removed" for that key
    Then neither the contract nor its generated function exists in that transaction
    When the writer rolls back
    Then both the contract and contract_validator_functions.v1_0_unused_orders are restored
    And the contract removed event is not stored
    When a log writer appends 1 using "order", "unused", version 1.0
    Then the write succeeds using the restored function

  @pgtap:validator-lifecycle
  Scenario: Preserve a validator when a referenced contract cannot be removed
    Given an event referencing "order", "created", version 1.0 has committed
    When a writer appends "contract removed" for "order", "created", version 1.0
    Then the append fails with SQLSTATE 23503
    And the contract, its existing event, and its generated function remain unchanged
    When a log writer appends 2 using that schema
    Then the write succeeds using the original validator

  @pgtap:validator-lifecycle
  Scenario: Never allocate a removed version again
    Given an unused string schema is registered for "order", "created", version 2.0
    When a writer appends "contract removed" for "order", "created", version 2.0 and commits
    And a writer registers a boolean schema for "order", "created"
    Then the new contract receives version 3.0
    And no contract exists for version 2.0

  @qa:validator-cache
  Scenario: Clear the removed validator only in the modifying session
    Given an unused integer schema is registered for "order", "unused", version 1.0
    And the writer has cached that validator inside a transaction that rolled back
    And a second writer connection has also cached that validator the same way
    When the writer appends "contract removed" for that key and commits on its own connection
    Then its session Map no longer holds the removed validator
    And the second connection still holds its cached reference

  @qa:validator-cache
  Scenario: Reject an event for a removed contract in a session with a stale reference
    Given an unused integer schema is registered for "order", "unused", version 1.0
    And the writer has cached that validator inside a transaction that rolled back
    When another connection appends "contract removed" for that key and commits
    And the writer appends 1 using "order", "unused", version 1.0 on its existing connection
    Then the write fails
    And no event row is inserted

  @qa:write-api
  Scenario Outline: Drop a rolled-back contract from the registering session
    Given the writer registers an integer contract for "order", "amended" in a transaction
    And the writer appends 1 using "order", "amended", version 1.0 in that transaction
    When the writer ends the transaction with <end>
    And the writer registers a string contract for "order", "amended" and it is allocated version 1.0
    Then appending 1 using "order", "amended", version 1.0 fails with "invalid contract"
    And appending "text" using "order", "amended", version 1.0 succeeds

    Examples:
      | end                                                        |
      | ROLLBACK                                                   |
      | ROLLBACK TO SAVEPOINT before the registration, then COMMIT |

  @qa:validator-cache
  Scenario: Report a sanitized name collision at registration
    Given a schema is registered for "order-items", "created", version 1.0
    When a writer registers a schema for "order_items", "created"
    Then the registration fails because the sanitized function name already exists
    And no contract registered event is stored for that attempt
    And the original schema and its validator function remain unchanged
