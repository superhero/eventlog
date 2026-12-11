Feature: The configuration of the portal server
  As an operator of the portal
  I want the portal to read its configuration from the settings
  So that the same variables and config files configure each part of the system

  The portal reads the keys pg.* of the connection and portal.* (RFC 0058). Each scenario
  gives its own variables and an environment without a config file, so it reads no config file
  of the developer.

  Scenario: The variables give the configuration
    When the portal reads its configuration with these variables:
      | variable                         | value      |
      | EVENTLOG_PG_HOST                 | db.example |
      | EVENTLOG_PG_PORT                 | 6432       |
      | EVENTLOG_PG_DATABASE             | ledger     |
      | EVENTLOG_PG_SSLMODE              | disable    |
      | EVENTLOG_PORTAL_HOST             | 127.0.0.1  |
      | EVENTLOG_PORTAL_PORT             | 9090       |
      | EVENTLOG_PORTAL_LOGINS_DATABASE  | admin      |
      | EVENTLOG_PORTAL_INSECURE_COOKIE  | true       |
    Then the configuration has the database host "db.example" and port 6432
    And the configuration has the event database "ledger" and the logins database "admin"
    And the configuration has the portal host "127.0.0.1" and port 9090
    And the configuration sends the cookie without TLS, and connects without TLS

  Scenario: Without variables the configuration has the defaults
    When the portal reads its configuration with no variables
    Then the configuration has the database host "localhost" and port 5432
    And the configuration has the event database "eventlog" and the logins database "postgres"
    And the configuration has the portal host "0.0.0.0" and port 8080

  Scenario: With no environment name, as in the portal image, the portal connects with TLS
    When the portal reads its configuration with no environment name
    Then the configuration connects with TLS

  Scenario: Only the environment local connects without TLS by default
    When the portal reads its configuration for the environment "local"
    Then the configuration connects without TLS

  Scenario: An IPv6 host in pg.url loses its brackets
    When the portal reads its configuration with these variables:
      | variable         | value                             |
      | EVENTLOG_PG_URL  | postgres://[::1]:5432/eventlog    |
    Then the configuration has the database host "::1" and port 5432
    And the configuration has the event database "eventlog" and the logins database "postgres"

  Scenario: A pg.url with an ssl parameter is refused
    When the portal reads its configuration with these variables:
      | variable         | value                                              |
      | EVENTLOG_PG_URL  | postgres://db.example/eventlog?sslrootcert=ca.pem  |
    Then the configuration fails with a message that contains "pg.url can give only user and password in its query"

  Scenario: A pg.url with the host in a query parameter is refused
    When the portal reads its configuration with these variables:
      | variable         | value                                         |
      | EVENTLOG_PG_URL  | postgres://db.example/eventlog?host=other.db  |
    Then the configuration fails with a message that contains "pg.url can give only user and password in its query"

  Scenario: The logins database cannot be the event database
    When the portal reads its configuration with these variables:
      | variable                         | value    |
      | EVENTLOG_PG_DATABASE             | eventlog |
      | EVENTLOG_PORTAL_LOGINS_DATABASE  | eventlog |
    Then the configuration fails with a message that contains "must not be the event database"

  Scenario: A variable with a value of the wrong type is an error
    When the portal reads its configuration with these variables:
      | variable              | value |
      | EVENTLOG_PORTAL_PORT  | eight |
    Then the configuration fails with a message that contains "portal.port"
