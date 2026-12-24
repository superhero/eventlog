Feature: Event write latency and throughput
  As a project maintainer
  I want comparable measurements of cached and uncached event writes, and of the validation step alone
  So that I can measure the cache benefit under sequential writes and concurrent writes, and in isolation

  ADR A09: a change is reported with an isolated result, the changed step alone, and an overall
  result, the effect on whole writes. The first rule specifies the overall comparison, and the
  second the isolated one. Neither holds a pass threshold or a measured result (SOP 0006).

  @qa:latency
  Rule: Whole writes are compared in paired measurement windows
    Each scenario uses an isolated benchmark database and non-superuser login connections.
    The main database remains unchanged. PostgreSQL remains running throughout the comparisons.
    The harness resets the benchmark database between scenarios and restores equivalent data before every measurement.
    Database preparation, connection establishment, and warm-up occur outside the measurement window.
    The uncached implementation resolves the persisted validator through plv8.find_function on every append.
    The cached implementation uses the production session Map. Neither implementation compiles schemas during measurement.
    Both implementations otherwise use the same write path, schema, payload sequence, permissions, and transaction boundaries.
    Each writer uses one connection and submits one standalone log_insert_with_retry call at a time.
    Each measurement uses fresh connections and a one-second warm-up for the selected implementation.
    Warm-up uses separate aggregates so both measurements begin with the same measured aggregate contents.
    The harness warms every writer connection and keeps those connections for its measurement.
    Each connection also primes its measured validator through an append in a transaction that is then rolled back.
    Priming occurs sequentially outside the measurement window so shared-aggregate writers do not block each other.
    Warm-up and priming calls must finish before the measurement starts.
    A fixture helper on each writer connection confirms its measured validator is cached in the write procedure's PLV8 context.
    Only one implementation runs at a time. No earlier writer remains active when the next measurement starts.
    Instrumentation and recording are identical for both implementations.
    Fixture observers have explicit read and activity-inspection permissions. Writers do not inherit observer permissions.

    Background:
      Given the harness can select cached or uncached validation in the isolated benchmark database
      And the same object schema is registered for every benchmark aggregate through "contract registered" events
      And both implementations receive the same valid object payload sequence
      And each comparison uses these four measurement pairs:
        | pair | first    | second   |
        | 1    | uncached | cached   |
        | 2    | cached   | uncached |
        | 3    | uncached | cached   |
        | 4    | cached   | uncached |
      And each implementation has one three-second measurement window per pair
      And the window applies to all writers together and uses a monotonic clock
      And every measurement starts from equivalent table contents and database statistics
      And the harness stops submitting calls when the measurement window ends
      And pending calls have at most one additional second to finish
      And writer statement_timeout is one second and lock_timeout is 750 milliseconds
      And each preparation operation has a five-second deadline
      And each comparison has a ninety-second deadline including preparation and cleanup
      And the complete latency feature has a twelve-minute deadline
      And exceeding a deadline cancels outstanding work and fails the run
      And the report records PostgreSQL and PLV8 versions, database settings, workload, and available machine resources
      And the report records these validity limits before measurement begins:
        | criterion                                        | limit                        |
        | paired ratio spread divided by median ratio      | 20 percent                   |
        | completed in-window calls per latency percentile | at least 1000                |
        | p95 client delay before submitting the next call | 1 millisecond                |
        | CPU use by the busiest load-generator worker     | below 90 percent of one core |
        | actual lock hold deviation from its target       | 10 milliseconds              |
        | difference between paired actual lock holds      | 10 milliseconds              |
      And paired ratio spread means the maximum paired ratio minus the minimum paired ratio
      And each latency percentile uses only successful calls submitted and completed within the measurement window
      And percentiles with fewer samples than the limit are reported as insufficient samples
      And insufficient latency samples do not invalidate an otherwise valid throughput comparison
      And client submission delay measures time from processing one call result to submitting the next call on that connection
      And each measurement records client submission delays and load-generator worker CPU use
      And each measurement records its start time, and the writer, submit time, end time, and SQLSTATE of each late or failed call
      And a call is late when it is open for more than 20 milliseconds, or 100 milliseconds after the lock release for a call submitted before it
      And while a call is late, a sampler with pg_read_all_stats reads each backend's state, wait event, blocking backends, and locks every 10 milliseconds, at most 100 times per window
      And each measurement records its sample count, its window class, and its long events with the backend that blocks them
      And each measurement records the database, host pressure, and checkpointer counter changes from before the window to after the drain, and the largest event loop delay
      And the report records the cancel lines of the server log with their context, and the checkpoint lines, also after a failure
      And each measurement records the WAL flushes and their time from PostgreSQL, and the writes and flushes of the database device with their times
      And the time of WAL I/O is recorded only when one clock read in the container takes at most 100 nanoseconds
      And a long event is limited by the disk when most of its samples wait for the WAL flush, and the flushes or the writes of the device in its open time average above 10 milliseconds and take at least half of that time
      And slow writes count only when the database wrote less than half of the bytes of the device in the window
      And only a call with no error, a statement or lock timeout, or no end can be limited by the disk
      And a comparison with a long event limited by the disk is marked inconclusive
      And a run with a long event limited by the disk fails, and never has the class reference
      And a write failure fails the run also when the disk explains it
      And the report computes its class from its evidence: reference, upper bound, or none for a run that did not complete
      And an unknown value never gives the class reference
      And a run asked for a reference refuses the start when another QA container runs, and fails when its evidence gives another class
      And a comparison with a baseline is marked as no proof unless both reports have the class reference
      And exceeding either client capacity limit marks the comparison inconclusive because the client can limit throughput
      And a failed warm-up or an unprimed cached writer prevents measurement and fails the run

    Scenario: Compare sequential cached writes against an uncached baseline
      Given one writer appends events to one aggregate
      When the harness runs the four measurement pairs
      Then each measurement reports successful commits completed within its window divided by the elapsed window duration
      And each measurement reports call latency p50, p95, and p99 with its sample count
      And call latency includes sending CALL, validation, insertion, commit, and receiving the result
      And calls completed during the drain period are reported separately from window throughput
      And failed, canceled, and unfinished calls are reported separately from successful throughput
      And an observer verifies every reported successful append has exactly one committed event
      And no write failure occurs during the valid workload
      And each pair reports cached throughput divided by its matching uncached throughput
      And the comparison reports the median paired ratio and the minimum and maximum paired ratios
      And results outside the configured acceptable spread are marked inconclusive
      And zero successful writes in either implementation make the comparison inconclusive

    Scenario: Compare concurrent writes across different aggregates against matching uncached baselines
      Given each writer appends to its own aggregate
      And the aggregates have distinct advisory lock keys
      When the harness runs four measurement pairs at each concurrency level:
        | writers |
        | 2       |
        | 4       |
      Then all writers start each measurement through a shared start barrier
      And each concurrency level has its own uncached baseline with the same number of writers
      And the report includes aggregate successful throughput and per-writer successful counts for each measurement
      And the report includes call latency p50, p95, and p99 with sample counts at each concurrency level
      And drain completions, failures, cancellations, and unfinished calls are reported separately
      And an observer verifies every reported successful append has exactly one committed event in its assigned aggregate
      And no write failure occurs during the valid workload
      And each concurrency level reports its median paired throughput ratio and its minimum and maximum paired ratios
      And results outside the configured acceptable spread are marked inconclusive
      And zero successful writes from any writer make its comparison inconclusive

    Scenario: Compare concurrent writes within one aggregate against matching uncached baselines
      Given all writers append to the same aggregate
      When the harness runs four measurement pairs for each condition:
        | writers | initial lock hold |
        | 2       | none              |
        | 4       | none              |
        | 2       | 250 milliseconds  |
        | 4       | 250 milliseconds  |
      Then each condition has its own uncached baseline with identical writer counts and lock coordination
      And all measured writers start each measurement through a shared start barrier
      And the held-lock conditions acquire the aggregate lock in a separate fixture transaction before that barrier opens
      And the fixture rolls back that transaction 250 milliseconds after the window starts
      And the fixture transaction contributes no successful append to the measured throughput
      And an observer confirms advisory lock waiting occurs in each held-lock measurement
      And the report records the actual fixture lock duration separately from call latency
      And actual lock hold means elapsed time from the shared start barrier until PostgreSQL releases the fixture lock
      And exceeding either lock hold validity limit marks the comparison inconclusive
      And total call latency still includes time waiting for the aggregate lock
      And each condition reports aggregate successful throughput and per-writer successful counts
      And each condition reports call latency p50, p95, and p99 with sample counts
      And drain completions, failures, cancellations, and unfinished calls are reported separately
      And an observer verifies every reported successful append has exactly one committed event in the shared aggregate
      And no write failure occurs during the valid workload
      And each condition reports its median paired throughput ratio and its minimum and maximum paired ratios
      And results outside the configured acceptable spread are marked inconclusive
      And zero successful writes from any writer make its comparison inconclusive

  @qa:microbench
  Rule: The validation step is compared in isolation

    make bench-micro runs qa/microbench.js. It creates an isolated database limited by default to 0.5 CPU and
    1 GiB RAM, registers one object contract, and measures inside one database session.
    The cached design uses the validator kept in the session. The uncached design resolves the
    persisted validator through plv8.find_function on every call.

    Scenario: Compare the cached validator against resolving it on every call
      Given both designs validate the same valid body through contract_validate
      And the lookup alone is also compared: the session Map against plv8.find_function
      When the harness runs 5 warm-up rounds and then 40 measured rounds in one session
      Then each round times both designs, and the order of the designs alternates from round to round
      And the warm-up rounds are not reported, so a cold start is not measured
      And each round reports microseconds per operation for each design
      And the report gives the median for each design
      And it gives the median paired ratio and the middle half of the paired ratios, from the 25th to the 75th percentile
      And the report records the raw rounds, the commit, the database limits and the host load at the start and the end
