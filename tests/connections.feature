Feature: Connection identity
  As the log
  I want each event to reference the connection that appended it
  So that ownership can follow a connection, not a login that replicas share

  The first append from a connection records it with a "connection registered" event, aggregate "system connection".
  A client can make that first append with connections_identify, which returns the connection ID and
  the notification channel. Its body holds the process ID and the start time of the connection, and the random
  token of the channel. The event ID is the connection ID.
  A trigger fills log.connection_id, so no client chooses it (ADR B05).
  A test observer has explicit SELECT grants on log and connections.

  @qa:consumer-unregister @pgtap:connections @pgtap:notification-channel
  Scenario: A client records its connection and learns its ID
    When a writer calls connections_identify
    Then the call returns the ID of a "connection registered" event for that connection
    And the call returns the notification channel of that connection
    And a second call returns the same ID and the same channel
    And each connection has its own ID

  @pgtap:connections
  Scenario: The first append from a connection records the connection
    When a writer appends an event from a new connection
    Then one "connection registered" event names the process ID, the start time and the login of that connection
    And the appended event references that connection
    And the "connection registered" event references no connection itself

  @pgtap:connections
  Scenario: The connection sorts before the first event that references it
    When a writer appends an event from a new connection
    Then the ID of the "connection registered" event sorts before the ID of the appended event
    So a replay in ID order inserts the connection first

  @pgtap:connections-session-settings
  Scenario: The start time does not depend on the caller's session settings
    Given a writer's session uses the time zone "Asia/Kolkata" and the date style "Postgres, DMY"
    When the writer appends an event from a new connection
    Then the recorded start time equals the real start time of the connection
    So the open connection is not taken as closed (ADR C02)

  @pgtap:connections
  Scenario: Later appends reuse the connection
    Given a writer has appended an event from its connection
    When the writer appends another event from the same connection
    Then both events reference the same connection
    And the connection is recorded once

  @qa:connections
  Scenario Outline: A rolled-back registration is registered again
    Given a writer begins a transaction and calls connections_identify
    And the writer rolls back <scope>
    When the writer calls connections_identify again
    Then the call returns a new ID, and only that registration remains

    Examples:
      | scope                                          |
      | to a savepoint taken before the registration   |
      | the whole transaction                          |

  @qa:connections
  Scenario: A committed registration is reused for the session
    Given a writer's registration is committed
    When the writer calls connections_identify in later transactions, and appends an event
    Then each call returns the same ID
    And the event references that connection

  @pgtap:connections-reused-pid
  Scenario: A new connection with a reused process ID is a new connection
    Given a connection was recorded and then closed
    When a new connection that got the same process ID appends an event
    Then a new "connection registered" event is stored, with the start time of the new connection

  @pgtap:connections
  Scenario: A client cannot append a connection event
    When a writer appends "connection registered" through log_insert_with_retry
    Then the call raises SQLSTATE 42501 with a message that contains "only the system appends"

  @pgtap:connections
  Scenario: The connection contract requires the process ID and the start time
    When a "connection registered" event with a process ID but no start time is validated
    Then validation raises an error: invalid contract

  @pgtap:connections
  Scenario: A client reaches only its own connection
    Then writer_log and publisher_log can execute connections_identify and connections_current
    But they cannot read the connections table

  Rule: The notification channel of a connection is private (ADR E03)

    LISTEN needs no privilege, and a notification can hold the event body. The connection ID is a
    value of a sequence, so it is easy to find. Thus the channel has a random token.

    @pgtap:notification-channel
    Scenario: The channel has a random token
      When a writer calls connections_identify
      Then the channel is "consumer_" and a version 4 UUID, and does not hold the connection ID
      And the UUID is the value of channel_token in the "connection registered" event
      And a registration after a rollback gets a new token

    @pgtap:notification-channel
    Scenario Outline: The connection contract requires the token
      When a "connection registered" event with <token> is validated
      Then validation raises an error: invalid contract

      Examples:
        | token                             |
        | no channel_token                  |
        | a channel_token that is not a UUID |

    @pgtap:notification-channel
    Scenario: A replay gives the same channel
      Given a state that does not record the connection
      When the owner inserts the stored "connection registered" event again
      Then the connection has the same row, with the same channel

    @pgtap:notification-channel
    Scenario: No client role reads the token
      Given a login with each client role, and the ID of the connection of another consumer
      When the login calls each function that it can execute
      Then the lists show the consumer ID
      But no output has the token
      And event_read and aggregate_read_events give the body of the "connection registered" event without channel_token
      And the login cannot read the tables log and connections

  Rule: The server ends the process of a client on a failed host (RFC 0028)

    A client on a failed host sends no close. The database has TCP keepalive defaults, so the
    server ends its process. An implementer can change the values with ALTER DATABASE or ALTER ROLE.

    @pgtap:connections
    Scenario: The database has keepalive defaults
      Then the database sets tcp_keepalives_idle 30, tcp_keepalives_interval 10, tcp_keepalives_count 3 and tcp_user_timeout 60000

    @qa:failed-host
    Scenario: A consumer on a failed host loses its unconfirmed work
      Given a new TCP session gets the database defaults
      And a consumer login sets shorter keepalives with ALTER ROLE
      And the consumer runs in its own container, and holds unconfirmed work in group "qa-failed-host"
      When the container leaves the network, so no close reaches the server
      Then the server ends the consumer's process, at least one second later
      And the next publication in group "qa-failed-host" records one "connection closed" event for the consumer
      And the work waits again
