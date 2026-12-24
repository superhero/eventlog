Feature: Consumers that die with work
  As the developer of a consumer with a long side effect, such as a payment
  I want to see what happens to the work of a consumer process that dies
  So that I can choose a recovery mode, and know which work can run two times

  make chaos runs these scenarios with real processes on one disposable database (RFC 0057,
  question 8). A stand-in consumer is a process that uses the SDK as SOP 0010 says. For each
  item, it confirms, records the side effect with the test, "does the task" (a random wait of
  300 to 600 ms), and finalizes. The consumer sends the event ID and the attempt number, and
  waits until the test has them before the task starts. Each message names the consumer ID of
  its connection. A consumer that "confirms late" waits 300 to 600 ms before it
  confirms. A consumer that "works serially" does one item at a time. A poison item stops each
  consumer that takes it at once, before the confirmation. A poison item "in its task" stops
  the consumer after the confirmation, when the task starts.

  The stand-in producer publishes each item as an idempotent event, with the item key as the
  root, one item each 50 ms. After a crash, a new producer reads its input again from the
  start.

  The test kills a consumer process with SIGKILL, or ends its database connection with
  pg_terminate_backend. A targeted kill fires on the first message of a consumer that matches
  it, one kill after the other. A random kill fires when the consumers took 5 to 60 % of the
  work, takes a consumer that has work in flight, and waits until one has. Each targeted and
  random kill must fire. After pg_terminate_backend, the stand-in connects again as a new
  consumer in the same process, with the SDK helper startConsumer. After SIGKILL, the test
  starts a new process in its group, except for the consumers with a name, such as consumer
  "A". A stand-in ends when another connection unregisters it, unless it stays. A run
  ends when each event is finalized or is a dead letter: the test waits for that state, not
  for a fixed time. Then the test reads the outcome of each event from the database.

  "Each event is finalized once or is a dead letter with its cause" means: nothing is lost;
  each finalized event has one "event finalized"; each dead letter belongs to a consumer that
  died, and has a cause that the recovery mode allows; with NO_RECOVERY and ACK_RECOVERY a task
  runs at most once, and an unconfirmed dead letter had no task; a task runs at most once for
  each attempt; the last task of a finalized event has the attempt number of its last
  assignment; NO_RECOVERY recovers no event; no event has more recoveries than the limit of its
  group; and with ACK_RECOVERY, confirmed work does not come back.

  The random values come from a seed. CHAOS_SEED is the base seed (default 57). Each scenario
  derives its own seed from it and from its name, and prints both seeds when it starts.
  CHAOS_EVENTS and CHAOS_KILLS change the size of the last scenario (make chaos SEED=...
  EVENTS=... KILLS=...).
  The same CHAOS_SEED, CHAOS_EVENTS and CHAOS_KILLS give the same plan of kills (progress and
  method). They also give the same seeds for the consumers that start first. The timing of the
  processes can still change the victims, the seeds of new consumers and the run.

  A gated item (RFC 0057, "Graceful stop, hung consumer, long side effect and restart"): the
  task of attempt 1 waits for a message of the test, or for the stop signal of its connection.
  A later attempt is a normal task. A side effect "that does not end" is a gate that the test
  never opens. No step of these scenarios asserts a time: each time limit only stops a test
  that hangs. To stop a consumer, the test sends a message, the stand-in calls stop() of the
  helper, and ends with code 0. A stop is not a death. "Gives the stop a time limit" means: the
  stand-in calls stop() again, with that limit. The test does it after consumer "B" finalized
  the released item, so the limit does not run while the helper unregisters. When the database refuses a
  confirmation with SQLSTATE 55000, the stand-in starts no task, and tells the test (SOP 0010,
  step 9). "The stop has not ended" means: the process answers a message of the test after the
  given state, and sent no end of the stop before that answer. "Crashes" means: a server
  process ends with SIGKILL, so PostgreSQL ends all connections, recovers and starts again, in
  the same container.

  Background:
    Given the contract of event "requested" of aggregate "task" is idempotent

  Scenario: NO_RECOVERY makes all unfinished work of a killed consumer a dead letter
    Given group "tasks" subscribes to the tasks with recovery mode "NO_RECOVERY"
    And 3 consumers in group "tasks" confirm late
    And the test kills a consumer in a task, with pg_terminate_backend
    And then the test kills a consumer before its confirmation, with SIGKILL
    When the producer publishes 24 items, and the run ends
    Then each event of group "tasks" is finalized once or is a dead letter with its cause
    And the event of the kill in a task is a confirmed dead letter
    And the event of the kill before its confirmation is an unconfirmed dead letter
    And the dead letters of group "tasks" include confirmed and unconfirmed work
    And group "tasks" recovered no event
    And no task in group "tasks" ran two times

  Scenario: ACK_RECOVERY gives unconfirmed work back, and makes confirmed work a dead letter
    Given group "tasks" subscribes to the tasks with recovery mode "ACK_RECOVERY"
    And 3 consumers in group "tasks" confirm late
    And the test kills a consumer in a task, with SIGKILL
    And then the test kills a consumer before its confirmation, with SIGKILL
    When the producer publishes 24 items, and the run ends
    Then each event of group "tasks" is finalized once or is a dead letter with its cause
    And the event of the kill in a task is a confirmed dead letter
    And the event of the kill before its confirmation is finalized, with attempt 2 or more
    And no task in group "tasks" ran two times

  Scenario: DLQ_RECOVERY gives confirmed work back, and the task can run two times
    Given group "tasks" subscribes to the tasks with recovery mode "DLQ_RECOVERY"
    And 3 consumers in group "tasks" confirm early
    And each 4th item has a deadline
    And the test kills a consumer in a task, with pg_terminate_backend
    And then the test kills a consumer in the task of an item with a deadline, with SIGKILL
    When the producer publishes 24 items, and the run ends
    Then each event of group "tasks" is finalized once or is a dead letter with its cause
    And the event of the kill in a task is finalized, with attempt 2 or more, and its task ran 2 times or more
    And the event of the kill in the task of an item with a deadline is a confirmed dead letter
    And the test reports how many tasks in group "tasks" ran two times or more

  Scenario: A poison item becomes a dead letter after the recovery limit, and the other work goes on
    Given group "tasks" subscribes to the tasks with the default recovery mode and limit
    And 3 consumers in group "tasks" work serially
    When the producer publishes 20 items, of which item 5 is poison, and the run ends
    Then the poison item is an unconfirmed dead letter of group "tasks" after 3 recoveries
    And 4 consumers died when they took the poison item
    And each other event of group "tasks" is finalized once

  Scenario: A poison task in DLQ_RECOVERY becomes a confirmed dead letter at the recovery limit
    Given group "tasks" subscribes to the tasks with recovery mode "DLQ_RECOVERY" and limit 2
    And 3 consumers in group "tasks" work serially
    When the producer publishes 20 items, of which item 5 is poison in its task, and the run ends
    Then each event of group "tasks" is finalized once or is a dead letter with its cause
    And the poison item is a confirmed dead letter of group "tasks" at the recovery limit, with tasks of attempts 1 to 3
    And 3 consumers died when they took the poison item

  Scenario Outline: The connection watcher moves the work of a killed consumer in a quiet group
    Given group "tasks" subscribes to the tasks with recovery mode "<mode>"
    And consumer "A" in group "tasks" holds its work <state>
    And the producer published 1 item, and consumer "A" holds it
    And consumer "B" registers in group "tasks"
    When the test kills consumer "A" while the connection watcher runs, and no new event comes
    Then consumer "B" gets the item with attempt 2 within 3 intervals of the connection watcher
    And each event of group "tasks" is finalized once or is a dead letter with its cause

    Examples:
      | mode         | state       |
      | ACK_RECOVERY | unconfirmed |
      | DLQ_RECOVERY | confirmed   |

  Scenario: A producer that sends its input again after a crash publishes each item once
    Given group "tasks" subscribes to the tasks with recovery mode "ACK_RECOVERY"
    When the producer publishes 20 items, the test kills it after item 10, and a new producer sends all items again
    Then the new producer gets the same event ID for each item that the first producer sent
    And each item has one event in the log, and one publication to group "tasks"

  Scenario: A chaos run in the three recovery modes loses nothing
    Given group "no" subscribes to the tasks with recovery mode "NO_RECOVERY"
    And group "ack" subscribes to the tasks with recovery mode "ACK_RECOVERY"
    And group "dlq" subscribes to the tasks with recovery mode "DLQ_RECOVERY"
    And 3 consumers in each group, of which 1 confirms late
    And the test kills consumers at random times, CHAOS_KILLS times (default 6)
    And the test kills the producer in the middle of its input
    When the producer publishes CHAOS_EVENTS items (default 60), and the run ends
    Then in each group, each event is finalized once or is a dead letter with its cause
    And the new producer gets the same event ID for each item that the first producer sent
    And each item has one event in the log, and one publication to each group
    And the test reports the totals of each group

  Rule: A graceful stop

    Scenario Outline: A graceful stop finishes the confirmed work, and gives the unconfirmed work back
      Given group "tasks" subscribes to the tasks with recovery mode "<mode>"
      And consumer "A" in group "tasks" works serially
      And the producer published 3 items, of which item 1 has a side effect that the test ends
      And consumer "A" started the task of item 1, holds item 2 unconfirmed, and item 3 waits
      When the test stops consumer "A"
      Then consumer "A" is unregistered from group "tasks", and its connection stays open
      And item 1 stays confirmed with consumer "A"
      And items 2 and 3 wait in group "tasks", with no recovery
      And the stop of consumer "A" has not ended
      When consumer "B" registers in group "tasks"
      And the test ends the side effect of item 1
      Then consumer "A" finalizes item 1, and its process ends with code 0
      And the confirmation of item 2 by consumer "A" is refused with SQLSTATE 55000, and consumer "A" starts no task for it
      And consumer "B" finalizes items 2 and 3 with attempt 1
      And each event of group "tasks" is finalized once or is a dead letter with its cause
      And group "tasks" has no dead letter, and recovered no event

      Examples:
        | mode         |
        | NO_RECOVERY  |
        | ACK_RECOVERY |
        | DLQ_RECOVERY |

    Scenario Outline: A stop does not end while a handler runs, and a kill then gives its work the outcome of the recovery mode
      Given group "tasks" subscribes to the tasks with recovery mode "<mode>"
      And consumer "A" in group "tasks" works serially
      And the producer published 2 items, of which item 1 has a side effect that does not end
      And consumer "A" started the task of item 1, and holds item 2 unconfirmed
      And consumer "B" registers in group "tasks"
      When the test stops consumer "A"
      Then consumer "B" finalizes item 2 with attempt 1
      And the stop of consumer "A" has not ended
      When the test kills consumer "A" while the connection watcher runs, and no new event comes
      Then item 1 of group "tasks" is "<item 1>"
      And each event of group "tasks" is finalized once or is a dead letter with its cause

      Examples:
        | mode         | item 1                                  |
        | NO_RECOVERY  | a confirmed dead letter                 |
        | ACK_RECOVERY | a confirmed dead letter                 |
        | DLQ_RECOVERY | finalized with attempt 2, after 2 tasks |

    Scenario Outline: A stop with a time limit ends while a handler hangs, and its work gets the outcome of the recovery mode
      Given group "tasks" subscribes to the tasks with recovery mode "<mode>"
      And consumer "A" in group "tasks" works serially
      And the producer published 2 items, of which item 1 has a side effect that does not end
      And consumer "A" started the task of item 1, and holds item 2 unconfirmed
      And consumer "B" registers in group "tasks"
      When the test stops consumer "A"
      Then consumer "B" finalizes item 2 with attempt 1
      And the stop of consumer "A" has not ended
      When the test gives the stop of consumer "A" a time limit of 100 milliseconds
      Then the stop of consumer "A" ends, and its process ends with code 0
      And item 1 of group "tasks" is "<item 1>"
      And each event of group "tasks" is finalized once or is a dead letter with its cause

      Examples:
        | mode         | item 1                                  |
        | NO_RECOVERY  | a confirmed dead letter                 |
        | ACK_RECOVERY | a confirmed dead letter                 |
        | DLQ_RECOVERY | finalized with attempt 2, after 2 tasks |

  Rule: A hung consumer and a long side effect

    Scenario Outline: A hung consumer keeps its confirmed work until an operator ends its connection
      Given group "tasks" subscribes to the tasks with recovery mode "<mode>"
      And consumer "C" in group "tasks" holds its work unconfirmed
      And the producer published 1 item, and consumer "C" holds it
      And consumer "A" in group "tasks" confirms early, and stays when another connection unregisters it
      And the producer published 1 more item, with a side effect that does not end, and consumer "A" started its task
      And consumer "B" registers in group "tasks"
      When the test kills consumer "C" while the connection watcher runs, and no new event comes
      Then the item of consumer "C" is "<item of C>"
      And the item of consumer "A" stays confirmed with consumer "A", and consumer "A" stays online
      And the ongoing list shows the item of consumer "A" with its confirmation time
      When another connection unregisters consumer "A" from group "tasks"
      Then the item of consumer "A" stays confirmed with consumer "A"
      When the operator ends the connection of consumer "A" with pg_terminate_backend
      Then the item of consumer "A" is "<item of A>"
      And each event of group "tasks" is finalized once or is a dead letter with its cause

      Examples:
        | mode         | item of C                  | item of A                               |
        | NO_RECOVERY  | an unconfirmed dead letter | a confirmed dead letter                 |
        | ACK_RECOVERY | finalized with attempt 2   | a confirmed dead letter                 |
        | DLQ_RECOVERY | finalized with attempt 2   | finalized with attempt 2, after 2 tasks |

    Scenario: A long side effect stays with its consumer while the connection watcher recovers other work
      Given group "tasks" subscribes to the tasks with the default recovery mode and limit
      And consumer "C" in group "tasks" holds its work unconfirmed
      And the producer published 1 item, and consumer "C" holds it
      And consumer "A" in group "tasks" confirms early
      And the producer published 1 more item, with a side effect that the test ends, and consumer "A" started its task
      And consumer "B" registers in group "tasks"
      When the test kills consumer "C" while the connection watcher runs, and no new event comes
      Then the item of consumer "C" is "finalized with attempt 2"
      And the item of consumer "A" stays confirmed with consumer "A", and consumer "A" stays online
      When the test ends the side effect of consumer "A"
      Then the item of consumer "A" is "finalized with attempt 1, after 1 task"
      And each event of group "tasks" is finalized once or is a dead letter with its cause

    Scenario Outline: Confirmed work that did not start stays with a consumer that stops
      Given group "tasks" subscribes to the tasks with recovery mode "<mode>"
      And consumer "A" in group "tasks" confirms each item at once, and does one task at a time
      And the producer published 3 items, of which item 1 has a side effect that does not end
      And consumer "A" started the task of item 1, and confirmed items 2 and 3
      And consumer "B" registers in group "tasks"
      When the test stops consumer "A"
      Then consumer "A" is unregistered from group "tasks", and its connection stays open
      And items 2 and 3 stay confirmed with consumer "A", and no event of group "tasks" is released
      And the stop of consumer "A" has not ended
      When the test kills consumer "A" while the connection watcher runs, and no new event comes
      Then items 2 and 3 of group "tasks" are "<items 2 and 3>", and consumer "A" started no task for them
      And each event of group "tasks" is finalized once or is a dead letter with its cause

      Examples:
        | mode         | items 2 and 3                          |
        | NO_RECOVERY  | confirmed dead letters                 |
        | ACK_RECOVERY | confirmed dead letters                 |
        | DLQ_RECOVERY | finalized with attempt 2, after 1 task |

  Rule: The dead letters of an incident

    Scenario: A service finds and handles each dead letter with one call for each
      Given group "tasks" subscribes to the tasks with recovery mode "NO_RECOVERY"
      And consumer "A" in group "tasks" works serially
      And the producer published 2 items, of which item 1 has a side effect that does not end
      And consumer "A" started the task of item 1, and holds item 2 unconfirmed
      And consumer "B" registers in group "tasks"
      When the test kills consumer "A" while the connection watcher runs, and no new event comes
      Then the dead-letter list of group "tasks" shows items 1 and 2, with consumer "A"
      And the dead-letter list shows a confirmation time for item 1, and SQL NULL for item 2
      And the dead-letter statistics count 2 dead letters of the aggregate
      When a connection with writer_log handles each dead letter of group "tasks"
      Then the connection made 2 calls, and each dead letter has one "dead letter handled"
      And the dead-letter list of group "tasks" is empty
      And the dead-letter statistics still count 2 dead letters of the aggregate

  Rule: A restart of the server

    Scenario: After a crash and a new start of the server, each consumer connects again, and its work gets the outcome of its recovery mode
      Given group "no" subscribes to the tasks with recovery mode "NO_RECOVERY"
      And group "ack" subscribes to the tasks with recovery mode "ACK_RECOVERY"
      And group "dlq" subscribes to the tasks with recovery mode "DLQ_RECOVERY"
      And 1 consumer in each group works serially
      And the producer published 2 items, of which item 1 has a side effect that does not end
      And in each group, the consumer started the task of item 1, and holds item 2 unconfirmed
      When the server crashes and starts again, and all its connections end
      Then each consumer process connects again as a new consumer, and no process ends
      And in group "no", item 1 is "a confirmed dead letter", and item 2 is "an unconfirmed dead letter"
      And in group "ack", item 1 is "a confirmed dead letter", and item 2 is "finalized with attempt 2"
      And in group "dlq", item 1 is "finalized with attempt 2, after 2 tasks", and item 2 is "finalized with attempt 2"
      And in each group, each event is finalized once or is a dead letter with its cause
