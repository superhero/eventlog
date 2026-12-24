@qa:capacity
Feature: Bounded event publication capacity curves
  As a project maintainer
  I want measured throughput and latency under explicit workload and resource limits
  So that I can compare capacity without treating a short latency comparison as a saturation result

  This specification is separate from the cached-versus-uncached latency comparisons.
  make bench runs qa/capacity.js. No existing database URI is accepted.
  The structure and each seed are built once for each structure of sql/, lineage/, src/plv8/ and the
  Dockerfile, and kept as template databases in a Docker volume (SOP 0006).
  Each measurement runs on a new copy of its template.
  The database matches the production PostgreSQL/PLV8 pins and uses the normal cached write path.
  make bench runs the smoke profile. PROFILE=capacity selects the full sweep, PROFILE=quick the
  workloads below 10,000,000 rows once each with 1 and 4 writers, PROFILE=history the
  history workloads only, and ONLY=<workload>,<workload> a selection. make bench-compare
  flags the cells of a report that fall behind a reference report by more than a margin.
  A metric with a flag that makes it not valid gets no verdict, and its cell is not clean (SOP 0006).
  Reports and historical measurements live in ignored .agents/benchmarks/capacity.
  Capacity runs are opt-in and are never added to the normal QA pipeline.
  No latency SLA or throughput pass threshold is assumed.
  Each live consumer is a real connection of a consumer login (ADR B05). The seed writes its connection
  as a placeholder. Before its first call, the consumer points the placeholder at its own server process,
  so the seeded history belongs to a connection that is open (RFC 0027). The consumer then listens and
  registers through consumers_register_with_retry. It confirms each notification through
  consumers_confirm_with_retry, one at a time on its own connection. In a lifecycle workload,
  the consumer also appends "event finalized" through log_insert_with_retry, and a
  call counts only when its event is finalized.
  VARIANT=check runs the closed-connection check (RFC 0026). VARIANT=none replaces it with a check that
  finds nothing. VARIANT=check,none runs both, in alternating order in each repetition.
  VARIANT=no-aggregates drops the trigger of the aggregates projection in the run database (RFC 0055).

  Background:
    Given a disposable PostgreSQL instance is limited to 0.5 CPU and 1 GiB RAM with no swap by default, or to the CPUSET, CPU and MEMORY of the run
    And the report records the limits in effect and the environment of the database
    And writers use non-owner logins without direct application table privileges
    And concurrency is bounded to at most 4 writers with one outstanding call per connection
    And every statement, phase and complete run has a bounded deadline
    And setup, connection establishment, cache warm-up and history seeding are excluded from measurement
    And each phase starts with equivalent live data for its declared history size
    And every writer is warmed on its actual write path before measurement
    And a monotonic clock defines one shared measurement window
    And calls stop being submitted when that window ends
    And in-flight calls and notifications have a bounded drain period
    And the report records source hashes, engine versions, settings, workload, resource limits and shared-host load
    And writers use statement_timeout one second and lock_timeout 750 milliseconds
    And no observed point is labeled as unrestricted host capacity or an SLA guarantee

  Scenario: Report a concurrency curve for the production write path
    Given a workload runs with 1, 2 and 4 writers in three independent repetitions
    When the opted-in capacity profile completes
    Then each point reports successful calls completed inside the window per second
    And successful drain completions are reported separately
    And call latency p50, p95 and p99 include commit and receiving the result
    And notification latency includes commit and receiving the notification
    And percentile sample counts and insufficient-sample flags are reported
    And repeats report the median and range rather than only the fastest result
    And errors, database CPU seconds per second, CPU quota use when a quota is set, throttling, memory and generator CPU/event-loop delay are reported
    And database CPU time for each committed event and the statements that took the most server time are reported
    And repetitions alternate the order of the writer counts
    And generator-limited or unavailable resource measurements are explicitly flagged

  Scenario Outline: Vary contention, recipient availability, fan-out and retained history
    Given the workload is <workload>
    When its bounded concurrency curve is measured
    Then its workload dimensions and queue row growth appear in the report
    And it is not pooled with unlike workloads into one capacity number

    Examples:
      | workload                                                                                  |
      | append to distinct aggregates                                                               |
      | append to one shared aggregate                                                              |
      | publish without subscriptions                                                             |
      | publish to four groups without online consumers                                           |
      | publish to one group with online consumers                                                |
      | publish to four groups with online consumers                                              |
      | publish to four groups, one for each writer's aggregate, with online consumers              |
      | publish with 1000 to 10000000 rows of queue history                                       |
      | publish, confirm and finalize each event, with 1000 to 10000000 rows of queue history     |
      | read the ongoing, unconfirmed, unassigned or dead-letter list over 1000000 rows of history |
      | read those lists with 10000 or 100000 unfinished rows in the queue history                |
      | publish a body requiring notification fallback                                            |
      | append events without a contract, so every call is raised                                 |
      | publish to one group with 1000 or 100000 offline consumers                                |
      | publish, confirm and finalize each event, with 100000 offline consumers in the group      |
      | read the unconfirmed list with 5000 unconfirmed rows of a closed consumer                 |
      | read each list filtered by a quiet aggregate or group among nine busy ones                  |

  Scenario: Seed the same queue history for every design
    Given a history workload with N rows of queue history, U of them unfinished
    And U is 100 or a tenth of N, whichever is smaller, unless the workload sets it
    When its template is seeded
    Then the first N minus U rows are finalized evenly over the 70 days before the seed
    And half of the unfinished rows are confirmed, and the other half belong to a consumer that is not online
    And that consumer's connection is closed, with a "connection closed" row, as its projections would write it
    And its confirmed rows are dead letters, as their projection would write them
    And for the unassigned list, that other half waits for a consumer instead
    And for the stuck-work case, that other half is unconfirmed
    And for the unconfirmed list, each live consumer has one unconfirmed event
    And the seed is built once and reused while the structure and the seed are unchanged

  Scenario: Seed a quiet aggregate among busy ones
    Given a quiet-filter workload with ten aggregates, each with its own group
    When its template is seeded
    Then aggregate capacity-0 in capacity-group-0 has half of the history, and 10 unfinished rows
    And the nine other aggregates share the other half, and the rest of the 10000 or 100000 unfinished rows
    And the queue rows are written in event order, as publications write them
    And the reads filter by the quiet aggregate, the quiet group, the quiet group's consumer with rows, a busy aggregate and a busy group
    And they also filter by combinations of them, and by the quiet consumer alone

  Scenario: Report each filter of a list read
    Given a read workload
    When a window ends
    Then the report records the rate and p95 of each filter
    And each filter runs 21 times on its own, with its plan
    And the report records its index, any sort, its actual rows, buffers and removed rows, and its median duration
    And with a CPU quota, a window at 95 % or more of the quota is flagged cpu_quota_saturated, so its p95 is not judged

  Scenario: Record only the plans of the list reads
    Given PLANS_ONLY=1
    When the profile runs
    Then each read workload is seeded and copied once, and gets no load
    And each filter runs 3 untimed reads, then 21 runs with its plan, as after a window
    And the other workloads are skipped, each with a printed note
    And the report records plans_only and any RANDOM_PAGE_COST, which is set in the run database

  Scenario: Seed the offline consumers of a group
    Given a churn workload with C offline consumers in its group
    When its template is seeded
    Then the group has C consumers whose connections are closed, each with its offline time
    And the seed fails if a consumer row differs from what its projections would write

  Scenario: Measure that a paced group keeps its pace under load
    Given make bench PROFILE=capacity JOBS=1 ONLY=publish-paced
    And groups capacity-group-0 and capacity-group-1 get every event, paced at 50 and 10 events in each second
    And the writers publish above both paces, and each window starts when a run of the pacer job has the window and 3 seconds left
    When the window ends
    Then the harness waits only for the consumers' confirmations, not for every notification
    And each paced group reports the largest number of assignments in any window of its seconds, from the stored "event queued" and "event assigned" times
    And it reports its assignments in the window against its pace over the window, as the fraction delivered
    And the flag pace_window_exceeded marks a window above the pace, and pace_delivered_below_90_percent a fraction below 0.9
    And the workload runs only when ONLY names it, and only with JOBS=1

  Scenario: Compare the cost of the closed-connection check
    Given VARIANT=check,none
    When a workload is measured
    Then each point is measured with and without the check, in alternating order
    And the report gives each variant its own curve

  Scenario: Compare the cost of the aggregates projection
    Given VARIANT=check,no-aggregates
    And no contract is idempotent
    When a workload is measured
    Then each point is measured with and without the projection trigger, in alternating order
    And each measurement gives its log rows and their aggregates rows from the window start
    And the run fails when a check row has no aggregates row, or a no-aggregates row has one

  Scenario Outline: Measure the recovery after a consumer process ends with unconfirmed work
    Given the workload <workload> runs in a lifecycle loop for one window
    And one consumer holds an unconfirmed event in group <held group>
    When the consumer process ends by <ending>
    Then the report gives the time from the end to the finalization of the held event, or not recovered
    And the report gives the time until the server process is gone
    And the report gives the finalized events per second before and after the end
    And errors of the ended consumer are counted separately from the other errors
    And the recovery workloads have no concurrency curve

    Examples:
      | workload                      | held group               | ending                       |
      | recover-crash-terminate       | the published group      | pg_terminate_backend         |
      | recover-crash-socket          | the published group      | closing its socket           |
      | recover-quiet-group-terminate | a group without events   | pg_terminate_backend         |
      | recover-quiet-group-socket    | a group without events   | closing its socket           |

  Scenario: Measure the failure path
    Given the workload appends events without a contract
    When its concurrency curve is measured in the capacity profile
    Then each point reports failures per second and failure latency percentiles
    And the smoke profile does not run this workload

  Scenario: Reconcile measured successes with stored and delivered effects
    When a load phase completes
    Then every acknowledged success has one committed event with a unique input token
    And queue counts match successful events multiplied by matching groups
    And assigned queue counts match groups with online consumers
    And every assigned consumer receives one notification for the event, listing its groups
    And every consumer confirmation succeeds, except the calls of a consumer that a recovery workload ended
    And in a lifecycle workload, every completed event is finalized
    And no notification exists for an unacknowledged event
    And any integrity mismatch fails the command with a nonzero exit status

  Scenario: Report the stages of each consumer group from the log
    When a load phase of a workload with a pace or a lifecycle completes
    Then each consumer group reports the count, the rate and the peak of the assignments, the confirmations and the finalizations in windows of the pace, or of 1 s with no pace
    And at the peak of each stage, the report gives the counts of all three stages in that window
    And each delivery attempt gives the time from the assignment to the confirmation, from the confirmation to the finalization, and from the assignment to the finalization
    And a release, a recovery or a dead letter ends a delivery attempt, so no time pairs across attempts
    And only an "event finalized" counts as a finalization, so a workload with no lifecycle reports none
    And in a lifecycle workload, the paired finalizations equal the finalized queue rows
    And the paced workload stores a timeline of the three rolling counts

  Scenario: Preserve errors as load observations without inventing an SLA
    Given a sustained phase encounters bounded SQL errors or raised failures
    When the phase is reported
    Then error counts and diagnostic examples remain visible beside successful throughput
    And errors are not counted as successful capacity
    And the report makes no SLA pass claim
    But setup failures, corruption, missing notifications or deadline failures make the command fail

  Scenario: Verify the harness with a small smoke profile
    Given the smoke profile uses 1 and 2 writers and short measurement windows
    And retained history is bounded to 100 rows for its history case
    When append, no-subscription, unassigned, fan-out, history, lifecycle, list-read, dead-letter read, churn and recovery cases finish
    Then all workload integrity checks pass without write errors
    And a JSON report is produced outside Git-tracked content
    And sparse samples are labeled insufficient for percentile conclusions
    And the smoke result is not advertised as measured production capacity

  Scenario: Cancel or time out without retaining the measurement database
    When the run is canceled or its deadline expires
    Then outstanding work stops within the configured bounds
    And a failed or partial report is retained when possible
    And writer, consumer and listener connections are closed
    And the measurement's copy of the template is dropped and the container stops
    And the next run drops any copy that a stopped run left
    And the process exits nonzero
