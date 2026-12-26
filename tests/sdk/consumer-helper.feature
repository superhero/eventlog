Feature: Keep a consumer online with the SDK
  As the developer of a consumer
  I want a helper that connects again after a lost connection
  So that a lost connection does not stop the consumption until a restart

  startConsumer makes the connection of the consumer, identifies it, listens, and registers it
  in its groups (SOP 0010). After a loss, it waits, then connects again as a new consumer (ADR
  B05, RFC 0057, option G). Each call of the handler gets the client, the consumer ID and the
  stop signal of its connection.

  The test gives the helper its wait function and a random value of 0. The helper then waits
  until the test lets it continue, and the test records each wait time. "The test ends the
  connection of the helper" means: the owner calls pg_terminate_backend for the server process
  of the consumer ID, with a timeout, and the call returns true when the process is gone.
  A handler that "holds" an event confirms it, and then does not return until its stop signal
  aborts or the test releases it. A handler that "ignores its stop signal" is a hung handler: it
  does not return in the scenario. A time limit of 100 ms is a limit that the stop reaches, and
  a time limit of 600000 ms is one that it does not reach. No step asserts a time.

  Background:
    Given the writer registers a contract for aggregate "order" and event "placed"
    And the writer subscribes group "tasks" to aggregate "order" and event "placed", with recovery mode "DLQ_RECOVERY" and limit 2

  Rule: The wait before a connection attempt

    Scenario Outline: The wait doubles after each failure, up to the cap
      When the test calculates the wait after <failures> failures, with a random value of <random>
      Then the wait is <milliseconds> milliseconds

      Examples:
        | failures | random | milliseconds |
        | 1        | 0      | 100          |
        | 1        | 1      | 200          |
        | 2        | 0      | 200          |
        | 6        | 0      | 3200         |
        | 7        | 0      | 5000         |
        | 7        | 1      | 10000        |
        | 2000     | 1      | 10000        |

    Scenario Outline: Reject options that are not valid
      When the helper starts with <options>
      Then the start fails with a RangeError
      And the helper made no connection

      Examples:
        | options                        |
        | no group                       |
        | a base wait of 0               |
        | a cap below the base wait      |
        | a renewal after 0 events       |
        | a renewal after 1.5 events     |

  Rule: Start

    Scenario: The helper starts a consumer
      When the helper starts in group "tasks"
      Then group "tasks" has one online consumer, the consumer of the helper
      And the helper reported the consumer as online, with a stop signal that is not aborted

    Scenario: The handler uses the client of its connection
      Given the helper starts in group "tasks", with a handler that completes, confirms and finalizes each event
      When the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      Then the handler gets the event with attempt 1, the consumer ID of the helper, and its client
      And the ongoing list of group "tasks" becomes empty

    Scenario: A first connection that fails rejects the start
      When the helper starts in group "tasks" with a wrong password
      Then the start fails with SQLSTATE "28P01"
      And the helper made 1 connection

    Scenario: A registration that fails rejects the start, and closes the connection
      When the helper starts in the reserved group "index builder"
      Then the start fails with SQLSTATE "42501"
      And no server process of the helper stays

  Rule: A lost connection

    Scenario: A lost connection gives the stop signal to the work in flight
      Given the helper starts in group "tasks", with a handler that holds each event
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the test ends the connection of the helper
      Then the stop signal of the held event aborts, with a ConsumerConnectionLostError of that consumer ID
      And the helper reports that error to onError one time
      And the helper waits 100 milliseconds before it connects again

    Scenario: A connection that ends during a statement of the handler is a lost connection
      Given the helper starts in group "tasks", with a handler that confirms each event and then runs a long statement on its client
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the server process of the helper runs the long statement
      When the test ends the connection of the helper
      And the test lets the helper continue
      Then the stop signal of the handler aborts, with a ConsumerConnectionLostError of that consumer ID
      And the helper is online in group "tasks" with a new consumer ID
      And onError got only the lost connection

    Scenario: The helper connects again as a new consumer, and gets the recovered work
      Given the helper starts in group "tasks", with a handler that holds each event
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the test ends the connection of the helper
      And the test lets the helper continue
      Then the helper is online in group "tasks" with a new consumer ID
      And group "tasks" has one online consumer, the consumer of the helper
      And the handler gets the event with attempt 2, the new consumer ID, and a stop signal that is not aborted
      And after a later event, the handler calls are attempt 1 on the first consumer, attempt 2 on the new consumer, and the later event
      And onError got only the lost connection

    Scenario: Each failed attempt makes the wait longer, and a connection starts it again
      Given the helper starts in group "tasks", with a base wait of 100 and a cap of 400 milliseconds
      And the next 3 connections of the helper use a wrong password
      When the test ends the connection of the helper
      And the test lets the helper continue after each wait
      Then the helper is online in group "tasks" with a new consumer ID
      And the helper reported 3 errors with SQLSTATE "28P01" after the lost connection
      And the waits were 50, 100, 200 and 200 milliseconds
      When the test ends the connection of the helper
      Then the helper waits 50 milliseconds before it connects again

    Scenario: A fatal error of another connection is not a lost connection
      Given the helper starts in group "tasks", with a handler that fails with a fatal error of another connection
      When the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      Then onError gets the fatal error of the handler, and the stop signal is not aborted
      And the helper made 1 connection

  Rule: A renewal after a number of events

    Scenario: The helper replaces its connection, and the new consumer gets the later events
      Given the helper starts in group "tasks", with a renewal after 2 events and a handler that completes, confirms and finalizes each event
      When the publisher publishes 5 events "placed" to aggregate "order"
      Then the handler gets each of the 5 events one time
      And the ongoing list of group "tasks" becomes empty
      And no connection of the helper got more events than it can, and the helper made 3 connections
      And the helper did not wait before a connection, and onError got no error

    Scenario: A renewal waits for the work in flight
      Given the helper starts in group "tasks", with a renewal after 1 event and a handler that holds each event
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      Then group "tasks" has no online consumer
      And the helper made 1 connection
      When the test releases the held event, and the handler finalizes it
      Then the helper is online in group "tasks" with a new consumer ID
      And onError got no error, and the stop signal of the held event is not aborted
      And the ongoing list of group "tasks" becomes empty

    Scenario: A stop during a renewal makes no new connection
      Given the helper starts in group "tasks", with a renewal after 1 event and a handler that holds each event
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      And group "tasks" has no online consumer
      When the application starts to stop the helper
      And the test releases the held event, and the handler finalizes it
      Then the stop ends
      And the helper made 1 connection
      And no server process of the helper stays

    Scenario: The time limit of a stop ends a renewal that waits for a hung handler
      Given the helper starts in group "tasks", with a renewal after 1 event and a handler that confirms each event and then ignores its stop signal
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      And group "tasks" has no online consumer
      When the application starts to stop the helper with a time limit of 100 milliseconds
      Then the stop ends
      And onError got only that error
      And the helper made 1 connection

    Scenario: A renewal that cannot connect waits as after a lost connection
      Given the helper starts in group "tasks", with a renewal after 1 event and a handler that holds each event
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      And the next 1 connections of the helper use a wrong password
      When the test releases the held event, and the handler finalizes it
      Then the helper waits 100 milliseconds before it connects again
      When the test lets the helper continue
      Then the helper is online in group "tasks" with a new consumer ID
      And onError got only an error with SQLSTATE "28P01"

  Rule: Stop

    Scenario: A stop unregisters the consumer and closes its connection
      Given the helper starts in group "tasks"
      When the application stops the helper
      Then group "tasks" has no online consumer
      And no server process of the helper stays
      And the stop signal of the consumer is not aborted

    Scenario: A stop waits for the work in flight
      Given the helper starts in group "tasks", with a handler that holds each event
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the application starts to stop the helper
      Then group "tasks" has no online consumer
      And the stop did not end
      When the test releases the held event, and the handler finalizes it
      Then the stop ends
      And the ongoing list of group "tasks" becomes empty

    Scenario: A stop during a wait makes no new connection
      Given the helper starts in group "tasks"
      And the test ends the connection of the helper
      And the helper waits 100 milliseconds before it connects again
      When the application stops the helper
      Then the stop ends
      And the helper made 1 connection

    Scenario: A stop during a connection attempt after a loss leaves no consumer online
      Given the helper starts in group "tasks"
      And the helper stops itself when it makes its next connection
      When the test ends the connection of the helper
      And the test lets the helper continue
      Then the stop ends
      And group "tasks" has no online consumer
      And no server process of the helper stays
      And the helper made 2 connections

    Scenario: A loss during a stop aborts the stop signal, and onError gets it one time
      Given the helper starts in group "tasks", with a handler that holds each event
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the application starts to stop the helper
      Then group "tasks" has no online consumer
      When the test ends the connection of the helper during the stop
      Then the stop ends
      And the stop signal of the held event aborts, with a ConsumerConnectionLostError of that consumer ID
      And the helper reports that error to onError one time
      And the helper made 1 connection

    Scenario: After its time limit, a stop ends with a hung handler, and the recovery mode applies
      Given the helper starts in group "tasks", with a handler that confirms each event and then ignores its stop signal
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the application starts to stop the helper with a time limit of 100 milliseconds
      Then the stop ends
      And the stop signal of the handler aborts, with a ConsumerStopTimeoutError of 100 milliseconds
      And onError got only that error
      And no server process of the helper stays
      And the helper made 1 connection
      When the consumer identifies its connection, listens, and registers in group "tasks"
      Then the consumer gets the notification with attempt 2, for group "tasks"

    Scenario: After its time limit, a stop with the mode ACK_RECOVERY makes the confirmed event a dead letter
      Given the writer subscribes group "tasks" to aggregate "order" and event "*", with recovery mode "ACK_RECOVERY" and limit 2
      And the helper starts in group "tasks", with a handler that confirms each event and then ignores its stop signal
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the application starts to stop the helper with a time limit of 100 milliseconds
      Then the stop ends
      And no server process of the helper stays
      When the consumer identifies its connection, listens, and registers in group "tasks"
      Then the event is a dead letter of the consumer of the helper in group "tasks"

    Scenario: The time limit also ends a stop that waits behind a statement of the handler
      Given the helper starts in group "tasks", with a handler that confirms each event and then runs a long statement on its client
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the server process of the helper runs the long statement
      When the application starts to stop the helper with a time limit of 100 milliseconds
      Then the stop ends
      And the stop signal of the handler aborts, with a ConsumerStopTimeoutError of 100 milliseconds
      And onError got only that error

    Scenario: A stop that ends before its time limit is the same as a stop with no limit
      Given the helper starts in group "tasks", with a handler that holds each event
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the application starts to stop the helper with a time limit of 600000 milliseconds
      Then group "tasks" has no online consumer
      And the stop did not end
      When the test releases the held event, and the handler finalizes it
      Then the stop ends
      And onError got no error, and the stop signal of the held event is not aborted
      And the ongoing list of group "tasks" becomes empty

    Scenario: A second call gives a time limit to a stop that has none
      Given the helper starts in group "tasks", with a handler that confirms each event and then ignores its stop signal
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the application starts to stop the helper
      Then group "tasks" has no online consumer
      And the stop did not end
      When the application starts to stop the helper with a time limit of 100 milliseconds
      Then the stop ends
      And onError got only that error

    Scenario: The time limit ends a stop whose connection was lost while a handler hangs
      Given the helper starts in group "tasks", with a handler that confirms each event and then ignores its stop signal
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the application starts to stop the helper
      Then group "tasks" has no online consumer
      When the test ends the connection of the helper during the stop
      And the application starts to stop the helper with a time limit of 100 milliseconds
      Then the stop ends
      And onError got the lost connection, and then the time limit of the stop

    Scenario: The time limit ends a stop that waits for a connection attempt
      Given the helper starts in group "tasks"
      And the next connection of the helper goes to a server that does not answer
      When the test ends the connection of the helper
      And the test lets the helper continue
      And the helper waits for the answer of that server
      And the application starts to stop the helper with a time limit of 100 milliseconds
      Then the stop ends
      And onError got the lost connection, and then the time limit of the stop
      And the helper made 2 connections

    Scenario Outline: Reject a time limit that is not valid, and stop nothing
      Given the helper starts in group "tasks"
      When the application stops the helper with a time limit of <limit> milliseconds
      Then the stop fails with a RangeError
      And group "tasks" has one online consumer, the consumer of the helper

      Examples:
        | limit      |
        | 0          |
        | -1         |
        | 2147483648 |

  Rule: Reports to the application

    Scenario: Another connection unregisters the consumer
      Given the helper starts in group "tasks"
      When the writer unregisters the consumer of the helper from group "tasks"
      Then onUnregistered gets the unregistration, with the consumer ID and the client of the helper
      And the helper made 1 connection

    Scenario: An error of a handler goes to onError
      Given the helper starts in group "tasks", with a handler that fails
      When the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      Then onError gets the error of the handler

    Scenario: An error of a handler after its stop signal is not reported
      Given the helper starts in group "tasks", with a handler that holds each event, and fails when its stop signal aborts
      And the publisher publishes event "placed" to aggregate "order" with root "123" and body '{}'
      And the handler holds the event with attempt 1
      When the test ends the connection of the helper
      And the test lets the helper continue
      Then the helper is online in group "tasks" with a new consumer ID
      And onError got only the lost connection
