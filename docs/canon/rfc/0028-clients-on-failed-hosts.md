# RFC 0028: Clients on failed hosts

2026-11-23 · Developer and Claude Code · Outcome: implemented

Follows RFC 0027, section 9. The closed-connection check (RFC 0026) finds a closed consumer
only after its server process ends. This RFC is about how the server process ends when the
client host fails.

## Problem

- A server process ends when its client closes the socket, or when the server ends it.
- If the client host loses power, or its network fails, no close reaches the server. The
  server process waits for the next message, and `pg_stat_activity` still lists it. The
  consumer stays online, and keeps its unconfirmed work.
- The server finds the loss only when TCP gives up:

  | Where                         | Idle connection  | Data not acknowledged, for example a notification |
  | ----------------------------- | ---------------- | ------------------------------------------------- |
  | RDS defaults (300 s, 30 s, 2) | about 6 min      | kernel retransmission, not checked on RDS         |
  | Linux defaults (local)        | about 2 h 11 min | about 15 min (`tcp_retries2`)                     |

## Facts

From the PostgreSQL 18 documentation, the RDS documentation on dead connections, and
`pg_settings` on the local database.

| Setting                            | What it does                                     | Context |
| ---------------------------------- | ------------------------------------------------ | ------- |
| `tcp_keepalives_idle`              | Idle time before the first keepalive (s)         | user    |
| `tcp_keepalives_interval`          | Time between keepalives without an answer (s)    | user    |
| `tcp_keepalives_count`             | Lost keepalives before the connection is dead    | user    |
| `tcp_user_timeout`                 | Time that sent data can stay unacknowledged (ms) | user    |
| `client_connection_check_interval` | Checks the socket while a query runs (ms)        | user    |
| `idle_session_timeout`             | Ends a session that is idle for too long (ms)    | user    |

- Context `user` means that each session has its own value. `ALTER DATABASE` sets the
  value for new sessions. So the install SQL can set it, the same on RDS and locally. No
  RDS parameter group is necessary.
- Keepalives apply only while no sent data waits for an acknowledgment. When data waits,
  `tcp_user_timeout` applies.
- `client_connection_check_interval` checks only while a query runs. A consumer that waits
  for a notification runs no query, so this setting does not help.
- `idle_session_timeout` would end each consumer that waits for a notification. Rejected.
- Over a Unix-domain socket, the TCP settings do nothing. The pgTAP tests connect this way.
- Client keepalives (libpq `keepalives_*`, node-postgres `keepAlive`) tell the client that
  the server is gone. They do not end the server process.
- A heartbeat from each consumer is a poll. Rejected (RFC 0027).

## Decision

1. `sql/` sets database defaults with `ALTER DATABASE`:

   | Setting                   | Default  |
   | ------------------------- | -------- |
   | `tcp_keepalives_idle`     | 30 s     |
   | `tcp_keepalives_interval` | 10 s     |
   | `tcp_keepalives_count`    | 3        |
   | `tcp_user_timeout`        | 60000 ms |

   The implementer calibrates them for the network, with `ALTER DATABASE` or `ALTER ROLE`.
2. SOP 0010 tells consumers to turn on client keepalives, and to connect again as a new
   consumer (ADR B05). A producer holds no work, so SOP 0009 does not change.
3. `client_connection_check_interval` stays 0.

Why these defaults:

- A failed client loses its unconfirmed work after about 60 s on both paths. The two paths
  give the same limit because `tcp_user_timeout` is idle + interval × count.
- 60 s is near the consumer failure limits of common brokers: RabbitMQ heartbeats 60 s,
  Kafka `session.timeout.ms` 45 s.
- The RDS defaults find an idle loss after about 6 min. AWS states about 1 min for the
  Aurora defaults, and says that lower values find a loss sooner.
- An idle time of 30 s keeps idle connections open through NAT gateways and load balancers,
  which close idle connections after some minutes. For example, the AWS Network Load
  Balancer closes them after 350 s.
- The cost is one small packet for each idle connection each 30 s, and each 10 s while a
  probe gets no answer.

## No work is processed twice

A closure releases only unconfirmed work. Confirmed work stays with the closed consumer
(RFC 0026). A consumer starts work only after its confirmation commits (SOP 0010, step 7).
So released work was never started, and no event is processed twice.

A short outage that ends a healthy consumer's process has these results:

- Its unconfirmed event goes to another consumer. The healthy consumer never started it.
- Its confirmed event stays with it. The new connection is a new consumer, so it cannot
  finalize that event, and the event stays unfinished. This is the same as after a crash.
- If the outage occurs while a confirmation commits, the client does not know the result.
  Either the event stays unconfirmed and goes to another consumer, or it is confirmed and
  stays unfinished. It is not processed twice.

The unfinished events of closed consumers are a separate open item.

## Tests

- pgTAP: the database defaults exist in `pg_db_role_setting`. A pgTAP session uses a Unix
  socket, so it cannot read the effective values.
- A probe in `qa/`: a consumer client runs in a second container on the Docker network. It
  registers and holds unconfirmed work. Then `docker network disconnect` removes it from
  the network, so no close reaches the server. The probe measures the time until the server
  process ends, and until the next assignment releases the work.
- On RDS: `SHOW` each value in a client session.

## Results (2026-11-23)

- `sql/8-connection-settings.sql` sets the defaults. A pgTAP test reads them from
  `pg_db_role_setting`.
- The probe `qa/failed-host.js`, in `make check`:
  - a new TCP session gets the four defaults;
  - the probe login sets 1 s, 1 s, 2 and 3000 ms with `ALTER ROLE`, so the probe is short;
  - after `docker network disconnect`, the server ended the consumer's process after 3.0 s;
  - the next publication recorded one "connection closed", and the work waited again.
- The probe needs `testcontainers` as a direct QA dependency. It was already in the tree
  under `@testcontainers/postgresql`, at the same version. The audit has the same 9
  moderate findings as before (RFC 0025).
- `CREATE DATABASE ... TEMPLATE` does not copy database settings. So the capacity benchmark
  copies run without these defaults. Its recovery workloads end a consumer with a close or
  a termination, so the keepalives do not affect them.

## Not examined

- RDS Proxy or another pooler between the client and the server. The settings then apply
  to the pooler's connection, not to the client's. SOP 0010 already forbids a pooler that
  shares connections.
