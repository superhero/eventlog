# RFC 0037: Minimal kernel

2026-11-24 · Developer and Claude Code · Outcome: design accepted, built 2026-11-28; ADR B04 revised

Follows RFC 0020. The kernel (`sql/`) holds only what must exist before the first event
can be stored and applied, or what the lineage cannot build. Everything else is a lineage
event, so the lineage shows how all state is built (developer). Today the kernel holds more
than that.

## Decisions

1. **Foreign keys on the log.** `event_streams` references `event_schemas` and
   `connections`. A structure event cannot alter the table that it is inserted in, so a
   lineage event cannot add these keys later. Both tables, and the contract projections,
   stay in the kernel (developer).
2. **Privilege on RDS.** Extensions, roles and grants of built-in roles need more privilege
   than the owner can have on RDS (RFC 0020). They stay in the kernel (developer).
   Corrected 2026-12-02: ADR B04 gives the reason. The owner must not have this privilege,
   because a structure event runs with the rights of the owner.
3. **Roles as events.** Roles belong to the cluster, and the replay check builds its second
   database in the same cluster. Later, if at all (developer).
4. **Validation in the kernel.** The lineage is appended like any later event, so it is
   validated when it is appended (developer). The kernel validates the system event schemas
   at the end of `sql/9-init.sql`, then creates the validation trigger. This replaces the
   check after the lineage (`9-verify-bootstrap`). Done: the trigger left lineage events
   0001–0002, which leaves a gap until the renumbering.

## Inventory

| Kernel today                                                        | Target          | Why                                                       |
| ------------------------------------------------------------------- | --------------- | --------------------------------------------------------- |
| Extensions (`sql/0`)                                                | Kernel          | Decision 2                                                |
| Validator schema (`sql/1`)                                          | Kernel          | The contract projection creates validators in it          |
| `event_streams`, `event_schemas`, allocated versions, `connections` | Kernel          | Decision 1                                                |
| Normalize, version allocation                                       | Kernel          | The contract projections use them                         |
| Contract triggers and projections (`sql/4`)                         | Kernel          | Decision 1                                                |
| Structure projection (`sql/4`)                                      | Kernel          | It applies the lineage                                    |
| Roles, failure recorder login and loopback (`sql/6`)                | Kernel          | Decisions 2 and 3                                         |
| `pg_read_all_stats`, keepalive defaults (`sql/8`)                   | Kernel          | Decision 2: they need the main user or the database owner |
| Revoke and pin of kernel routines (`sql/7`)                         | Kernel, smaller | Only for the routines that stay                           |
| System contracts (`sql/9-init`)                                     | Kernel          | Already events. Appended with a plain insert              |
| `event_failures`, failure routines (`sql/2`, `sql/5`)               | Lineage         | Nothing before the append needs them                      |
| System subject check, supplied version check (`sql/3`)              | Lineage         | Only the append entry point uses them                     |
| Append entry point (`sql/5`)                                        | Lineage         | The roles use it, the bootstrap does not                  |
| Consumer guards in the entry point                                  | Lineage, later  | Added by `routine replaced` with the consumer layers      |
| Group locks, and the group lock in the append (`sql/3`, `sql/5`)    | Lineage, later  | Only the consumer layers use them                         |
| Validation procedure, its trigger function and trigger              | Kernel          | Decision 4. Done                                          |

## Bootstrap

1. The kernel.
2. The system event schemas, with a plain insert by the owner. A check validates them, and
   the kernel creates the validation trigger (decision 4).
3. The lineage, with a plain insert by the owner. `build.js` writes inserts, not calls of
   `event_streams_insert`. The trigger validates each lineage event.

The bootstrap runs in one transaction with no other writer, so it needs no append lock.

## New lineage order

1. Failure records: table, raise, insert (granted to `failure_recorder`), record and raise.
2. Append: the system subject check, the supplied version check, `event_streams_insert`,
   and the entry point (granted to writers, publishers and derivers).
3. The current layers. The queue layer adds the group locks, and replaces the append and
   the entry point to lock groups and guard the consumer events.

## Steps

1. Move the items, and renumber `lineage/` (ADR A03: no migrations during development).
2. Change `build.js` and `9-init` to plain inserts.
3. `make check` and the replay check.
4. Update ADR B04, RFC 0020, SOP for changing the structure, and the presentation (RFC
   0022).

## Built (2026-11-28)

Steps 1–4 are done. The kernel has no entry point. `sql/9-init.sql` and `build.js` insert
the system contracts and the lineage with plain inserts. The replay check passes with the
same 449 catalog and contract items as before.

| Moved from             | Object                                                                | Lineage   |
| ---------------------- | --------------------------------------------------------------------- | --------- |
| `sql/3`                | `event_subject_is_system`                                             | 0001      |
| `sql/3`                | `event_schemas_reject_supplied_version`                               | 0002      |
| `sql/3`                | `event_body_limit`, `event_body_size`, `event_body_oversized`         | 0003–0005 |
| `sql/5`                | `event_body_check`                                                    | 0006      |
| `sql/5`                | `event_streams_insert`, without the group locks                       | 0007      |
| `sql/5`, `sql/8` grant | `event_streams_insert_with_retry`, with the consumer and index guards | 0008      |
| `sql/3`                | `consumer_group_lock`, `consumer_group_try_lock`                      | 0022–0023 |
| `sql/5`                | `event_streams_insert` replaced: the group locks                      | 0024      |

Lineage order: the append path (0001–0008), subscriptions and consumers (0009–0021), the
group locks and the replacement (0022–0024), the queue, connection and route layers
(0026–0097), the index builder and the list indexes (0099–0113). Numbers 0025 and 0098 were
left free: they held two replacements of the entry point, now merged into 0008. Since
2026-11-29, 0025 holds `consumer-group-paces` (RFC 0035), and 0098 is still free.
The other files keep their relative order.

Judgments, where the inventory was out of date:

- **Failure records:** RFC 0041 removed them, so the lineage has no failure group. The
  failure path that remains is the raise in each entry point.
- **Body limit** (RFC 0034, not in the inventory): only the entry points use it, so it is
  in the append group.
- **Entry points:** the inventory names the append entry point; it is now
  `event_streams_insert_with_retry`. Its grant moved from `sql/8` to `granted_to`.
- **Queue layer:** the group locks and the replacement come just before
  `consumer_queues`. Before them, a `consumer coordination` append takes the subject lock,
  which also keeps commit order. Only the setup appends there, so behavior is the same.
- **Guards:** the entry point holds the consumer and index guards from the start. They
  compare names only, so they do not need the later layers. First they came with their
  layers, so the entry point was defined three times (developer, 2026-11-28).
- **Indexes 0094–0101 and the filter helper 0102** of RFC 0033: already lineage, renumbered
  to 0105–0113 with the index builder files.
- **Kept in the kernel:** normalization, version allocation and validator naming (the
  contract projections use them), and the structure projection helpers.
- `qa/integration.js` now points a plpgsql_check finding at the last definition of a
  replaced routine.
