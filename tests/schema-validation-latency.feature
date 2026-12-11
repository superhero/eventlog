@qa:latency
Feature: Compare schema validation engines under the same event workloads
  As a project maintainer
  I want paired Ajv and Apache avro-js measurements
  So that I can compare the implementations without confusing engine effects with measurement order

  This feature reuses the seven workload conditions, timing windows, warm-up, priming, and validity limits of the
  whole-write rule in event-latency.feature.
  Both engines validate the same deterministic nested JSONB payload sequence through standalone log_insert_with_retry calls.
  The schemas describe corresponding fields and types. Generated integers stay within Avro int bounds.
  This comparison measures validation and committed event writes rather than binary serialization.
  Contracts and runtime bundles are prepared outside the timed windows.
  All measured clients use non-superuser logins with permission-group membership and no direct table access.
  Each engine has its own isolated database per workload, with identical aggregate names and contract version 1.
  The harness restores empty event tables and equivalent statistics before every measurement.
  Writers use fresh connections, complete warm-up, and prime their measured validators before timing.
  Avro types are prepared before measurement even in the uncached function-resolution control.
  The uncached control resolves the persisted validator on each append; it does not repeatedly compile the contract.
  Payload generation, client instrumentation, deadlines, PostgreSQL settings, and resources are identical for both engines.
  The report preserves the source SQL and runtime hashes, package versions, raw samples, and declared validity limits.

  Background:
    Given the harness uses these four balanced measurement rounds:
      | round | first        | second       | third        | fourth       |
      | 1     | Ajv uncached | Avro uncached | Ajv cached   | Avro cached  |
      | 2     | Avro cached  | Ajv cached    | Avro uncached | Ajv uncached |
      | 3     | Avro uncached | Ajv uncached | Avro cached  | Ajv cached   |
      | 4     | Ajv cached   | Avro cached   | Ajv uncached | Avro uncached |

  Scenario: Compare production cached writes across engines
    When the harness runs all seven workload conditions
    Then matching cached measurements are paired within each round
    And each pair reports Avro throughput divided by Ajv throughput
    And each workload reports the median paired ratio, its range, and both engines' latency percentiles and sample counts
    And every successful call is checked against a committed event in its assigned aggregate
    And client, lock-hold, zero-throughput, and ratio-spread validity checks apply before interpreting the comparison
    And a failed validity check marks that comparison inconclusive

  Scenario: Retain function-resolution controls for each engine
    When the harness runs the same workload conditions with cached and uncached resolution
    Then each engine has a matching uncached control for every condition
    And cache ratios are computed within that engine and round
    And neither engine compiles a schema during a timed window

  Scenario: Preserve the original reference while controlling for drift
    Given a previously recorded Ajv baseline
    When the paired Ajv and Avro comparison completes
    Then the original baseline and its samples remain unchanged
    And the report distinguishes historical Ajv results from refreshed Ajv results
    And engine conclusions use the interleaved paired measurements
