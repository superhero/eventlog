Feature: Event transactions and concurrent writes
  As a log writer
  I want transaction outcomes and concurrent appends to preserve per-aggregate consistency
  So that committed events remain visible in their expected order

  This feature covers transaction boundaries, the advisory locks in log_insert, and the
  retries in the public wrappers.
  Domain and contract events lock their aggregate. Events on aggregate "system consumer coordination" lock
  each consumer group they name instead, in name order, so unrelated groups do not wait.
  "appends consumer registered" means a call of consumers_register_with_retry, because the append
  entry point rejects that event.
  Each scenario starts with an isolated database and independent writer connections.
  All scenario connections use non-superuser logins.
  Writers inherit the permission roles required by their calls.
  A separate test observer has explicit SELECT grants on contract and log.
  The observer has pg_read_all_stats membership for inspecting writer activity and lock waits.
  These test fixture permissions are not granted to writers.
  Connections use READ COMMITTED isolation unless stated otherwise.
  An observer starts a new statement for each visibility check.
  Concurrency steps coordinate connections explicitly and inspect lock waits through the test observer.
  They use bounded timeouts to detect a hang, not fixed sleeps to infer ordering.
  ID comparisons use the order of the event IDs, which come from a sequence.

  Background:
    Given "contract registered" events have registered integer schemas for these event keys:
      | aggregate  | event   | version |
      | orders   | created | 1       |
      | orders   | amended | 1       |
      | payments | created | 1       |
    And "order" and "payments" have distinct advisory lock keys

  Rule: The caller's transaction determines whether successful writes persist

    @qa:write-api @pgtap:log-procedures
    Scenario: Commit a successful standalone append before returning control
      When a writer calls log_insert_with_retry for "order", root "123", "created", version 1.0 with 1 in autocommit mode
      Then the call succeeds and returns an event ID
      And an observer can read the event after the call completes

    @qa:transactions
    Scenario: Keep a successful append private until its explicit transaction commits
      Given writer A begins a transaction
      When writer A appends 1 using "order", "created", version 1.0
      Then the call succeeds and returns an identifier
      And its transaction remains open
      But an independent observer cannot see the uncommitted event
      When writer A commits
      Then the observer can read the event under the returned identifier

    @pgtap:log-procedures
    Scenario: Roll back successful appends together
      Given writer A begins a transaction
      And appends 1 and 2 using "order", "created", version 1.0
      When writer A rolls back
      Then neither event is stored
      And neither returned identifier identifies a committed event

    @qa:write-api
    Scenario: A standalone failure does not change earlier committed events
      Given a standalone append of 1 to "order", "created", version 1.0 has committed
      When the writer appends "invalid" to the same key in a new standalone call
      Then the call raises the original validation error
      And the earlier event remains stored unchanged
      And no event row is inserted for the rejected attempt
      When the same connection appends 2 to that key in another standalone call
      Then the write succeeds
      And both valid events remain stored

    @qa:write-api
    Scenario Outline: A failure aborts the caller's transaction
      Given writer A begins a transaction
      And appends 1 using "order", "created", version 1.0
      When writer A invokes <routine> with invalid input
      Then the call raises the original error and writer A's transaction is aborted
      When writer A ends the transaction with ROLLBACK
      Then the earlier successful event is not stored

      Examples:
        | routine                                             |
        | log_insert_with_retry           |
        | log_insert_and_queue_with_retry |

    @qa:transactions
    Scenario Outline: A COMMIT after a failure rolls back
      Given writer A begins a transaction
      And appends 1 using "order", "created", version 1.0
      And writer A invokes <routine> with invalid input
      When writer A ends the transaction with COMMIT
      Then the earlier successful event is not stored

      Examples:
        | routine                                             |
        | log_insert_with_retry           |
        | log_insert_and_queue_with_retry |

    @qa:write-api
    Scenario: Roll back contract registration and dependent events together
      Given writer A begins a transaction
      When writer A appends "contract registered" with {"aggregate":"order","event":"confirmed","schema":{"type":"integer"}}
      Then the append succeeds without committing the transaction
      And the stored event body contains "version": "1.0"
      When writer A appends 1 using "order", "confirmed", version 1.0
      Then the append succeeds using the contract registered in that transaction
      When writer A rolls back
      Then neither the registration event, the new contract nor its dependent event remains
      When writer A registers the same key again in a new transaction and commits
      Then the allocated version is 1.0, because the rolled-back allocation never committed

  Rule: Appends serialize within an aggregate until their transactions end

    @qa:transactions
    Scenario Outline: Wait for a preceding transaction even when events differ
      Given writer A begins a transaction
      And appends 1 using "order", "created", version 1.0
      When writer B starts a standalone append of 2 using "order", "<event>", version 1.0
      Then the test observer observes writer B waiting for writer A's advisory lock
      And writer B has not completed its append
      And the observer cannot see either uncommitted event
      When writer A commits
      Then writer B completes and commits its append
      And both events are visible
      And writer A's event identifier sorts before writer B's event identifier

      Examples:
        | event   |
        | created |
        | amended |

    @qa:transactions
    Scenario: Hold an aggregate lock across multiple appends in one transaction
      Given writer A begins a transaction
      And appends 1 using "order", "created", version 1.0
      When writer B starts a standalone append of 3 using the same key
      And the test observer observes writer B waiting for writer A's advisory lock
      And writer A appends 2 using "order", "amended", version 1.0 in its existing transaction
      Then writer A's second append succeeds without waiting for writer B
      And writer B still cannot complete
      When writer A commits
      Then writer B completes and commits
      And the committed event identifiers sort in payload order 1, 2, 3 within "order"

    @qa:transactions
    Scenario: Release the aggregate lock when the preceding transaction rolls back
      Given writer A begins a transaction
      And appends 1 using "order", "created", version 1.0
      And writer B is waiting to append 2 using the same key
      When writer A rolls back
      Then writer B completes and commits its append
      And only writer B's event is visible

    @qa:transactions
    Scenario: Allow another aggregate to commit while the first aggregate remains locked
      Given writer A begins a transaction
      And appends 1 using "order", "created", version 1.0
      When writer B appends 2 using "payments", "created", version 1.0 in a standalone call
      Then writer B completes and commits while writer A's transaction is still open
      And the payments event is visible to the observer
      And writer A's orders event is not yet visible to the observer
      When writer A commits
      Then both events are visible
      And no relative identifier order is required between the different aggregates

    @qa:transactions
    Scenario: A rejected standalone append releases its aggregate lock
      Given writer A rejects "invalid" using "order", "created", version 1.0 in a standalone call
      And that call has raised its validation error
      When writer B appends 2 using the same key
      Then writer B completes and commits without waiting for writer A to disconnect
      And only writer B's event is stored

    @qa:transactions
    Scenario: Disconnecting with an open transaction releases its aggregate lock
      Given writer A begins a transaction
      And appends 1 using "order", "created", version 1.0
      And writer B is waiting to append 2 using the same key
      When writer A's connection closes without committing
      Then its transaction rolls back and releases the aggregate lock
      And writer B completes and commits its append
      And only writer B's event is stored

  Rule: Consumer coordination events serialize within a consumer group

    @qa:transactions
    Scenario: Coordination events for the same group wait for each other
      Given writer A begins a transaction
      And appends "consumer registered" for group "billing"
      When writer B starts a standalone append of "consumer registered" for group " Billing "
      Then the test observer observes writer B waiting for writer A's advisory lock
      When writer A commits
      Then writer B completes and commits its append
      And writer A's event identifier sorts before writer B's event identifier

    @qa:transactions
    Scenario: Coordination events for different groups do not wait for each other
      Given writer A begins a transaction
      And appends "consumer registered" for group "billing"
      When writer B appends "consumer registered" for group "shipping" in a standalone call
      Then writer B completes and commits while writer A's transaction is still open
      And no relative identifier order is required between the different groups

    @qa:queue-assignment
    Scenario: Publications to unrelated groups do not wait for each other
      Given group "billing" subscribes to "order" "created" version 1.0
      And group "settlement" subscribes to "payments" "created" version 1.0
      And publisher A begins a transaction and publishes 1 using "order", "created", version 1.0
      When publisher B publishes 2 using "payments", "created", version 1.0 in a standalone call
      Then publisher B completes and commits while publisher A's transaction is still open

  Rule: The wrappers retry deadlocks and lock timeouts before they raise

    # Not checked: the pauses. tests/pgtap/write-retry.sql counts the attempts.
    @qa:write-api @partial
    Scenario: A lock that is never released is raised as a lock timeout
      Given the observer holds the "order" aggregate lock in an open transaction
      And writer A sets lock_timeout to 100 milliseconds
      When writer A appends 1 using "order", "created", version 1.0
      Then the call raises SQLSTATE 55P03
      And the append pauses 20 then 30 milliseconds between its attempts

    @qa:write-api
    Scenario: A lock released while the writer waits lets the append succeed
      Given the observer holds the "order" aggregate lock in an open transaction
      When writer A appends 1 using "order", "created", version 1.0
      And the observer commits after it sees writer A wait for the lock
      Then the append succeeds and returns an event_id

    @pgtap:write-retry
    Scenario Outline: Retry or raise by SQLSTATE
      Given a diagnostic fixture raises SQLSTATE <sqlstate> on every attempt of an append
      When writer A appends a valid event through log_insert_with_retry
      Then the wrapper makes <attempts> attempts
      And the call raises SQLSTATE <sqlstate>

      Examples:
        | sqlstate | attempts |
        | 40P01    | 3        |
        | 55P03    | 3        |
        | 40001    | 1        |

    @pgtap:write-retry
    Scenario: A constraint violation is raised after one attempt
      Given a diagnostic fixture raises SQLSTATE 23514 on every attempt of an append
      When writer A appends a valid event
      Then the wrapper makes 1 attempt
      And the call raises SQLSTATE 23514

    @pgtap:write-retry
    Scenario: An append succeeds on the third attempt
      Given a diagnostic fixture raises SQLSTATE 55P03 on the first 2 attempts of an append
      When writer A appends a valid event through log_insert_with_retry
      Then the wrapper makes 3 attempts
      And the call returns the event_id of the one stored event

    @pgtap:write-retry
    Scenario Outline: The consumer entry points make three attempts after a lock timeout
      Given a diagnostic fixture raises SQLSTATE 55P03 on each coordination event of group "qa-retry-group"
      When a consumer calls <routine> for group "qa-retry-group"
      Then the entry point makes 3 attempts
      And the call raises SQLSTATE 55P03

      Examples:
        | routine                                 |
        | consumers_register_with_retry           |
        | consumers_confirm_with_retry            |
        | consumers_unregister_with_retry         |
        | consumers_handle_dead_letter_with_retry |
        | consumers_unregister_other_with_retry   |

    @qa:transactions
    Scenario Outline: The consumer entry points raise the lock timeout of a held group lock
      Given the observer holds the lock of group "billing" in an open transaction
      And writer A sets lock_timeout to 100 milliseconds
      When writer A calls <routine> for group "billing"
      Then the call raises SQLSTATE 55P03

      Examples:
        | routine                         |
        | consumers_register_with_retry   |
        | consumers_confirm_with_retry    |
        | consumers_unregister_with_retry |

  Rule: An event ID is a NUMERIC from a sequence, with one text form

    @pgtap:event-id-form
    Scenario: The key accepts only the one text form, and each payload gives an ID as text
      Given the log, the notification forms and the statistics of the events
      When an append gives an ID with a trailing zero, NaN, Infinity, 0 or a negative number
      Then the append fails on the key
      And the text form of an ID above 2^53 keeps each digit
      And each notification gives the ID as a JSON string
      And an event with a high ID and an old time is not in the recent days of the statistics
