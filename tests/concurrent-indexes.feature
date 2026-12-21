Feature: Concurrent indexes
  As the owner of the log
  I want an index on a table with data to be built without blocking writes
  So that a structure change after deployment does not stop the writers

  A lineage event schedules the build with concurrent_indexes_schedule, which queues it for the
  consumer group "index builder". A pg_cron job runs the builder every 10 seconds. Each run is a
  consumer for its whole cycle. The build runs after the commit, as a one-time pg_cron job, and
  the builder appends the result (RFC 0031, ADR A12).

  Rule: Build after the commit, and record the result

    @qa:concurrent-indexes
    Scenario: Build a scheduled index while writes continue
      Given table "qa_concurrent" has 100000 rows
      When the owner schedules "CREATE INDEX CONCURRENTLY IF NOT EXISTS qa_concurrent_n ON qa_concurrent (n)"
      And a writer inserts a row before the build ends
      Then "concurrent index succeeded" is appended for that scheduled event
      And the index is valid
      And the queued build is finalized, and no build job is left

    @qa:concurrent-indexes
    Scenario: Record a failed build, and remove its invalid index by event
      When the owner schedules a unique index on a column with duplicate values
      Then "concurrent index failed" is appended with a message that names the duplicate values
      When the owner schedules "DROP INDEX CONCURRENTLY IF EXISTS qa_concurrent_unique"
      Then "concurrent index succeeded" is appended, and the index is gone

    @qa:concurrent-indexes
    Scenario: Reject a definition with a second statement
      When the owner schedules a definition that adds "; DROP TABLE qa_concurrent"
      Then the call fails with a message that the definition is unexpected

    @qa:concurrent-indexes
    Scenario: Let only the system append a result
      When a deriver appends "concurrent index succeeded"
      Then the call fails with a message that only the system appends it

    @qa:concurrent-indexes
    Scenario: Append nothing when no build waits
      Given no build is queued
      When the builder runs
      Then no "consumer registered" event is appended for "index builder"

    @qa:concurrent-indexes
    Scenario: Leave a dead letter when the builder stops during a build
      Given the builder confirmed a build
      When its connection closes before the build ends
      Then the build is a dead letter
      And the next run removes the build job when its run has ended, and appends nothing

    @qa:jobs-after-setup
    Scenario: Run the builder after the setup with no configuration reload
      Given a server that started before the setup created the pg_cron jobs
      When the setup commits the lineage
      Then pg_cron starts a run of "index builder" with no configuration reload

    @pgtap:structure-drops
    Scenario: Build the index in a replay without waiting
      Given a log with "concurrent index scheduled" and "concurrent index succeeded"
      When a new database replays it
      Then "concurrent index succeeded" builds the index without CONCURRENTLY
