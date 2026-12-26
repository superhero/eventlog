# RFC 0044: Aggregate, event and root

2026-11-29 · Developer and Claude Code · Outcome: decided, built 2026-11-29

The model gets new terms. The intent is to align the model with Domain-Driven Design and
event sourcing. A behavior is what an aggregate does. An event records that one instance
of an aggregate did the behavior. The terms show that relation directly.

- **Finding:** "event stream subject" and "event name" are not terms of Greg Young, Eric
  Evans or Martin Fowler. Greg Young also uses "stream" with a different meaning: one
  aggregate instance, for example `order-123`. This system has one log for all events.
- **Comparison:**

  | Term today           | Greg Young (EventStoreDB)                             | Eric Evans                            | Martin Fowler | CloudEvents                             |
  | -------------------- | ----------------------------------------------------- | ------------------------------------- | ------------- | --------------------------------------- |
  | Event stream         | `$all`. A stream is one aggregate instance.           | No term                               | Event log     | No term                                 |
  | Event stream subject | Category, the part of the stream name before the dash | Aggregate (the type)                  | No term       | No match. `subject` names one instance. |
  | Event name           | Event type                                            | Domain event, named in the past tense | Event type    | `type`                                  |
  | Version              | Event version                                         | No term                               | No term       | Part of `type`, or `dataschema`         |

- **Developer:**
  - Rename "event stream" to "log".
  - Rename "event stream subject" to "aggregate".
  - Rename the column "event name" to "event". A behavior is what an aggregate does. The
    event must record that the behavior happened, so it names what happened.
  - Add a column, "root". It holds the instance ID of the entity that is the aggregate
    root.
- **Model after the refactor:**

  | Today                | New term  | Meaning                                                                     |
  | -------------------- | --------- | --------------------------------------------------------------------------- |
  | Event stream         | Log       | The one ordered record of all events                                        |
  | Event stream subject | Aggregate | The named kind of entity that the events are about, for example `order`     |
  | Event name           | Event     | What happened to the aggregate, in the past tense, for example `placed`     |
  | (new column)         | Root      | The instance ID of the entity that is the aggregate root, for example `123` |
  | Version              | Version   | No change                                                                   |

- **Relations:**
  - An event records that one root of an aggregate did a behavior.
  - An event contract is the agreed form of the events of one aggregate, event and
    version.
  - A subscription selects events by aggregate, event and version.
- **Dropped:**
  - "Event type": in PostgreSQL, a type is also a data type.
  - "Category": it comes from a stream-name convention of EventStoreDB, not from the model.
  - "Stream" in the meaning of Greg Young: aggregate and root together cover it.
  - "Subject": NATS uses it in the same meaning, but it is not a term of Domain-Driven
    Design.
  - "Behavior" as the name of the column: a behavior is what an aggregate does. The
    column must name what happened.
  - "Event log": the developer selected "log".
- **Claude Code noted:**
  - In Domain-Driven Design, the "aggregate root" is the root entity, not its identity.
    So the definition of root must say that root is the instance ID of that entity. The
    ID of the aggregate root also identifies the aggregate instance.
  - "Event" then has two meanings: the record in the log, and the column that names what
    happened. Rule 3 of SOP 0014 requires one meaning for each term. The definitions must
    keep the two meanings apart.
  - "Log" is a common word. PostgreSQL also has a server log, which RFC 0041 uses for
    failures. Rule 2 of SOP 0014 requires a common word in context.
  - Name an aggregate in the singular, for example `order`, not `orders`.
  - Each root can have its own sequence of versions. A writer can then check the version
    of a root before a write. This is not decided.
- **Open:**
  - Done: the system subject is now `derived behavior`, in American spelling, as STE
    requires.
  - Done: the root of each system event. See the decisions.
  - Not now: a subscription that selects by root (developer, 2026-11-29).
  - Done: the entries of `canon/ubiquitous-language.md` change in the same change as the
    code (SOP 0014, rule 6).
  - Done: the ADRs that use the old terms change too, for example B01, D02, D04, E01 and
    F01.
  - Done: the role names end in `_log`, for example `writer_log` and `reader_log`
    (commit `81d87f1`).
- **Decisions (developer, 2026-11-29):**
  - Rename in the code and the documents. The table `event_streams` is `log`. The columns
    `event_subject` and `event_name` are `aggregate` and `event`. The subscription patterns
    `subject_pattern` and `subject_lquery` are `aggregate_pattern` and `aggregate_lquery`.
    Each routine, trigger, index, constraint, parameter, JSON key and message changes with
    them, for example `event_streams_insert_with_retry` is `log_insert_with_retry`.
  - The table `event_schemas` is `contract`, in the singular. Its columns are `aggregate`,
    `event`, `version`, `schema` and `format`. The column `event_schema_version` is
    `version` in each table. The term "Event contract" is "Contract". The routines drop the
    prefix `event_schemas_`, for example `contract_validate`, and the schema of the
    validators is `contract_validator_functions`.
  - A new column `root TEXT NOT NULL` holds the instance ID of the aggregate root, for
    example `123`. A check rejects an empty root, as for the other names.
  - Each write gives the root. The write entry points take it after the aggregate:
    aggregate, root, event, version, body.
  - A schedule stores the root of the event that it publishes. The "schedule registered"
    body has the key `root`.
  - Consumers receive the root with each event: `event_read` returns it, and a
    notification holds it after the aggregate. The queue rows and the "event queued" body
    do not hold it, because no list filters by root.
  - System aggregates start with the word `system`, so they cannot conflict with the
    domain model: `system contract`, `system connection`, `system consumer coordination`,
    `system derived behavior` and, since RFC 0051, `system login`. An aggregate is a system
    aggregate when its first word (its first ltree label) is `system`. A client cannot
    register a contract or append an event of another aggregate that starts with that word
    (SQLSTATE 42501). `system login` has its own entry point,
    `login_profiles_save_with_retry` (RFC 0051), so `log_insert_with_retry` refuses it too. A
    subscription with the pattern `system.*` is accepted, but system aggregates get no routes.
  - The table `event_schemas_allocated_versions` is dropped. The allocated versions are
    the roots of the contract events in the log, read through the partial index
    `log_contract_root` on `log (root COLLATE "C") WHERE aggregate = 'system contract'`.
    The C collation keeps the roots of one key in one range of the index. A removal stays
    in the log, so a removed version is never given out again. Major and minor compare as
    integers. The advisory lock still serializes the allocation.
  - Review (2026-11-29): a removal of a contract that does not exist is rejected (SQLSTATE
    42704), and the "schema removed" contract allows only valid names and versions of at
    most nine digits. Without this, a removal could put a root such as `order.placed.x.1.0`
    in the log and break the allocation for its key.
  - Review (2026-11-29): a registration that allocates a version needs READ COMMITTED
    (SQLSTATE 25000). The advisory lock does not renew an older snapshot. A replay supplies
    the version, so the rule does not apply to it. The bootstrap and the structure replay
    run in READ COMMITTED. `qa/write-api.js` tests the rule, because pgTAP runs each file
    in one transaction.
  - A subscription cannot select by root yet.
  - Each system event gets the root of the object that it is about:

    | Aggregate                      | Events                                                                                                                                                                                                                               | Root                                                                                                                                                   |
    | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
    | `system contract`              | contract registered, contract removed                                                                                                                                                                                                | `aggregate.event.version` of the contract, for example `order.placed.1.0`. The system sets it from the body, because the system allocates the version. |
    | `system derived behavior`      | each structure event, and concurrent index scheduled, succeeded and failed                                                                                                                                                           | The object name in the body, for example `log_insert`, or the job or index name                                                                        |
    | `system consumer coordination` | consumer group subscription registered and removed, consumer registered and unregistered, consumer group paced, unpaced, limited and unlimited, event released, dead-lettered, confirmed, finalized and expired, dead letter handled | The normalized consumer group name                                                                                                                     |
    | `system consumer coordination` | event queued, event assigned                                                                                                                                                                                                         | The ID of the queued event. These events can name more than one group.                                                                                 |
    | `system consumer coordination` | schedule registered, removed and run                                                                                                                                                                                                 | The normalized schedule name                                                                                                                           |
    | `system connection`            | connection registered                                                                                                                                                                                                                | The connection ID, which is the ID of this event. The system sets it.                                                                                  |
    | `system connection`            | connection closed                                                                                                                                                                                                                    | The ID of the closed connection                                                                                                                        |
    | `system login`                 | login profile saved                                                                                                                                                                                                                  | The login, which is the session user (RFC 0051)                                                                                                        |

  - `log_insert_with_retry` rejects a structure or coordination event with another root.
    The system sets the root of a contract event and of a connection event, and replaces a
    root that the caller gives.
- **Build plan:**
  1. Kernel (`sql/`): rename the table, the columns, the constraints and the routines.
     Add `root` to `log`. The contract trigger sets the root of contract events. The
     bootstrap contracts use the new keys and the singular names.
  2. Lineage: rename the files and the `-- name:` headers that hold the old terms. Add the
     root to the write entry points, to `log_insert`, to the schedules and to the
     notifications. Add the root check to `log_insert_with_retry`. `build.js` gives each
     structure event its object name as the root.
  3. QA (`qa/`), pgTAP and replay: follow the new names, the new parameter and the new
     notification positions.
  4. Documents: the ubiquitous language, the ADRs, the SOPs, the feature files,
     `qa/README.md` and `make help`. The RFCs in `docs/canon/rfc` are history. Only their links
     to renamed files change.
  5. `make format`, `make lint` and `make check`. Then search for the old terms.
- **Built (2026-11-29):**
  - pgFormatter reads `aggregate` as the keyword of CREATE AGGREGATE, and `log` as a
    function. `qa/pgformat-allman.pl` now treats both as identifiers, so they keep their
    case and the layout of CREATE TABLE.
  - `tests/pgtap/roots.sql` tests the roots. The notification test checks the new position.
  - `tests/pgtap/contract-versions.sql` tests the allocation from the log, and that its
    query reads `log_contract_root`. `tests/pgtap/system-aggregates.sql` tests the word
    `system`.
  - pgFormatter also knows `version`, `schema` and `format` as words, but it keeps them
    as written in these positions.
  - The advisory lock keys, such as `eventlog:consumer-group`, and the product name
    `eventlog` do not change. They name the project, not the log.
- **Sources:**
  - [Eric Evans, DDD Reference](https://domainlanguage.com/wp-content/uploads/2016/05/DDD_Reference_2015-03.pdf)
  - Greg Young, Versioning in an Event Sourced System (Leanpub)
  - [Kurrent, Event streams](https://docs.kurrent.io/server/v24.10/features/streams)
  - [Kurrent, System projections](https://docs.kurrent.io/server/v26.1/features/projections/system.html)
  - [Martin Fowler, Domain Event](https://www.martinfowler.com/eaaDev/DomainEvent.html)
  - [Martin Fowler, Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html)
  - [CloudEvents specification](https://github.com/cloudevents/spec/blob/main/cloudevents/spec.md)
