Feature: Avro schema validation cache
  As a log writer
  I want to reuse prepared Avro validators in my backend
  So that warm event writes do not resolve functions or compile Avro types again

  Each scenario starts with an isolated database initialized from the project SQL.
  All scenario connections use non-superuser logins that do not own application objects.
  Writers inherit writer_log. Contracts are registered by appending "contract registered" to aggregate
  "system contract" with format "avro", and removed by appending "contract removed".
  A separate observer has fixture SELECT grants on contract and log.
  Writers receive no observer permissions and cannot execute generated validators or contract_load_avro directly.
  Registration validates the contract and persists a wrapper containing its definition.
  A fresh writer backend loads avro-js and compiles its own Avro type on first use.
  globalThis.cachedSchemaValidators stores prepared callables. It has no expiry.
  globalThis.preparedAvroValidators retains the prepared Avro validators used by persisted wrappers.
  Both caches belong to one backend and are not shared across connections.
  Contracts never change and removed versions are never reused, so neither cache needs expiry or eviction.
  Removing a contract clears its entries from both caches in the modifying backend only.
  Fixture instrumentation counts runtime loads, persisted-function resolutions, and Avro compilations separately in the write owner's PLV8 context.
  Counts exclude contract registration in other backends and do not change validation behavior.
  Fixture helpers can inspect the calling writer's caches.
  Calls run as standalone transactions unless a scenario explicitly opens a transaction.
  Generic naming and removal rules are covered in json-schema-validation-cache.feature.
  General validation rules are covered in avro-schema-validation.feature.

  Background:
    Given an Avro "int" contract is registered for "order", "created", version 1.0
    And a fresh log writer connection is available

  @qa:validator-cache
  Scenario: Prepare the persisted validator on the first write and reuse its callable
    When the writer appends 1 using "order", "created", version 1.0
    Then the write succeeds through contract_validator_functions.v1_0_created_orders
    And that persisted validator is resolved once
    And the Avro runtime is loaded once in the writer backend
    And the Avro contract is compiled once in that backend
    And both caches contain its prepared validator
    And cachedSchemaValidators holds the prepared callable rather than the persisted wrapper reference
    And no schema is read and no function is created
    When the same connection appends 2 in another transaction
    Then the write succeeds through the cached callable
    And no further persisted-function resolution, runtime load, or Avro compilation occurs
    And the stored payload remains 2

  @qa:validator-cache
  Scenario: Reuse the prepared type when callers resolve the persisted wrapper repeatedly
    Given a fixture helper can resolve and call the private wrapper in the write owner's PLV8 context
    And the writer has not created its callable Map
    When the fixture resolves and invokes that wrapper twice with valid payloads on the same connection
    Then both validations succeed
    And the wrapper is resolved twice but the Avro type is compiled only once
    And preparedAvroValidators contains that prepared type
    And the callable Map remains uncreated

  @qa:validator-cache
  Scenario: Keep Avro versions independent in both caches
    Given an Avro "string" contract is registered for "order", "created", version 2.0
    When the writer appends 1 using version 1.0
    And appends "new" using version 2.0 on the same connection
    Then both writes succeed
    And both caches contain distinct entries for v1_0_created_orders and v2_0_created_orders
    And each Avro contract is compiled once in that backend
    When the writer appends 2 using version 1.0
    Then the integer callable is reused without affecting the string callable

  @qa:validator-cache
  Scenario: Keep cached contracts independent across schema formats
    Given a JSON Schema string contract is registered for "order", "created", version 2.0
    When the writer appends 1 using version 1.0
    And appends "new" using version 2.0 on the same connection
    Then both writes succeed through their own cached validators
    And preparedAvroValidators contains only the Avro entry
    And JSON Schema validation does not create another prepared Avro entry
    And the callable Map holds both formats

  @qa:integration @qa:validator-cache
  Scenario: Prepare an independent Avro type in each writer backend
    Given the first writer has successfully appended 1 using the Avro contract
    When a second writer connection appends 2 using the same contract
    Then the second backend loads the Avro runtime and compiles its own type once
    And both writes use the same persisted validator definition
    And neither backend replaces the other backend's caches

  @qa:validator-cache
  Scenario: Reject an invalid payload without replacing the prepared validator
    Given the writer has successfully appended 1 using the Avro contract
    When that connection appends "invalid" using the same key
    Then the call fails with an Avro type validation error
    And neither cache entry is removed or replaced
    When that connection appends 2 using the same key
    Then the write succeeds without another Avro compilation or persisted-function resolution

  @qa:validator-cache
  Scenario: Retry a missing validator after its contract is registered
    When the writer appends 1 using "order", "pending", version 1.0
    Then the call fails with "no contract for orders/pending/1"
    And neither cache contains an entry for that key
    When a writer registers an Avro "int" contract for "order", "pending"
    And the original writer retries 1 using that key on its existing connection
    Then the write succeeds after resolving and preparing the new validator
    And no cached miss prevents the retry

  @qa:validator-cache
  Scenario: Clear both cache entries when the contract is removed in this backend
    Given an unused Avro "string" contract is registered for "order", "unused", version 1.0
    And the writer has primed that validator through an append that was rolled back
    And a second writer connection has primed it the same way
    When the writer appends "contract removed" for that key and commits on its own connection
    Then neither of its caches contains an entry for the removed contract
    And the second connection still holds its callable and prepared type
    When the writer appends "value" using the removed key
    Then the call fails because no contract exists for that key
    And no event is inserted
    And the absent validator is not cached

  @qa:validator-cache
  Scenario: Reject an event for a removed contract in a backend with stale entries
    Given an unused Avro "string" contract is registered for "order", "unused", version 1.0
    And the writer has primed that validator through an append that was rolled back
    When another connection appends "contract removed" for that key and commits
    And the writer appends "value" using the removed key on its existing connection
    Then the write fails
    And no event row is inserted

  @qa:restart
  Scenario: Rebuild a prepared Avro type after a server restart
    Given the Avro contract and its wrapper have committed
    And the writer has warmed both caches
    When the isolated PostgreSQL server restarts while preserving its data
    And the writer opens a fresh non-superuser connection
    Then the contract and persisted wrapper remain stored
    And the new backend has neither cache nor a loaded Avro runtime
    When that connection appends 1 using the registered contract
    Then validation succeeds without another contract registration or function creation
    And the backend loads the runtime and compiles the type once
    When that connection appends 2 using the same contract
    Then it reuses the prepared callable without another compilation
