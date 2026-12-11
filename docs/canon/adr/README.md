# Architecture decision records

IDs are a topic letter plus a number within the topic (SOP 0001).

## A. Foundations

| ADR                                           | Decision                                                         | Status                 |
| --------------------------------------------- | ---------------------------------------------------------------- | ---------------------- |
| [A01](A01-three-document-types.md)            | Decisions, procedures and discussion are kept apart              | Accepted               |
| [A02](A02-amazon-rds.md)                      | Stay deployable on Amazon RDS for PostgreSQL                     | Accepted               |
| [A03](A03-portable-validation.md)             | Validation is portable; no migrations during development         | Accepted               |
| [A04](A04-makefile-interface.md)              | The Makefile is the project's interface                          | Accepted               |
| [A05](A05-pgtap.md)                           | Database behavior is tested with pgTAP                           | Accepted               |
| [A06](A06-pg-stat-statements.md)              | Query performance is observed with pg_stat_statements            | Accepted               |
| [A07](A07-dblink.md)                          | Failure records use a separate connection through dblink         | Superseded by RFC 0041 |
| [A08](A08-few-dependencies.md)                | Depend on as little as the job allows                            | Accepted               |
| [A09](A09-isolated-and-overall-benchmarks.md) | Benchmarks report isolated and overall results                   | Accepted               |
| [A10](A10-expected-outcomes-in-gherkin.md)    | Expected outcomes are specified in Gherkin                       | Accepted               |
| [A11](A11-ltree.md)                           | Subscription patterns use the ltree extension                    | Accepted               |
| [A12](A12-pg-cron.md)                         | Scheduled work uses pg_cron, with one event database per cluster | Accepted               |
| [A13](A13-one-ubiquitous-language.md)         | One ubiquitous language defines the terms of the bounded context | Accepted               |

## B. Event model

| ADR                                              | Decision                                              | Status                        |
| ------------------------------------------------ | ----------------------------------------------------- | ----------------------------- |
| [B01](B01-log-is-the-source-of-truth.md)         | The log is the source of truth                        | Accepted                      |
| [B02](B02-replay-in-event-id-order.md)           | Events replay in event_id order                       | Accepted                      |
| [B03](B03-failures-are-recorded-and-reported.md) | Failed writes are recorded and reported               | Accepted, revised by RFC 0041 |
| [B04](B04-structure-from-events.md)              | The system's structure is built from events           | Accepted                      |
| [B05](B05-events-reference-their-connection.md)  | Each event references the connection that appended it | Accepted                      |

## C. Access and write path

| ADR                                   | Decision                                              | Status   |
| ------------------------------------- | ----------------------------------------------------- | -------- |
| [C01](C01-controlled-entry-points.md) | Writers act only through controlled entry points      | Accepted |
| [C02](C02-isolated-entry-points.md)   | Entry points are not affected by the caller's session | Accepted |
| [C03](C03-commands-and-queries.md)    | Commands change state, functions compute              | Accepted |
| [C04](C04-granular-roles.md)          | Permission roles are granular building blocks         | Accepted |

## D. Contracts

| ADR                                  | Decision                                                 | Status   |
| ------------------------------------ | -------------------------------------------------------- | -------- |
| [D01](D01-json-schema-and-avro.md)   | JSON Schema by default, Avro supported                   | Accepted |
| [D02](D02-immutable-contracts.md)    | Contracts never change                                   | Accepted |
| [D03](D03-precompiled-validation.md) | Contracts are compiled once and reused                   | Accepted |
| [D04](D04-name-normalization.md)     | Contract names are normalized; events must match exactly | Accepted |
| [D05](D05-major-minor-versions.md)   | Contract versions are major.minor                        | Accepted |

## E. Delivery

| ADR                                              | Decision                                           | Status   |
| ------------------------------------------------ | -------------------------------------------------- | -------- |
| [E01](E01-pattern-subscriptions.md)              | Subscriptions select events by pattern and version | Accepted |
| [E02](E02-push-delivery.md)                      | Events are pushed to consumers                     | Accepted |
| [E03](E03-notify-on-commit.md)                   | Consumers are notified when an event commits       | Accepted |
| [E04](E04-time-decides-only-in-the-live-path.md) | Time decides work only in the live path            | Accepted |

## F. Code

| ADR                         | Decision                | Status   |
| --------------------------- | ----------------------- | -------- |
| [F01](F01-naming.md)        | One name per concept    | Accepted |
| [F02](F02-allman-layout.md) | Code uses Allman layout | Accepted |
