# RFC 0038: Subscriptions with ltree patterns

2026-11-25 · Developer and Claude Code · Outcome: built and benchmarked

Resolves RFC 0036 E1. RFC 0003 asked for a benchmark of regular expressions against
wildcards and a routing table before ADR E01 is accepted. That benchmark never ran.

## Findings

- A regular expression is a search, not a full match, and it is case-sensitive (E4). A
  writer's pattern runs in the publications of other writers (E3).
- The real need is wildcards (RFC 0003). PostgreSQL has no built-in word-level wildcards.
- Extensions on RDS for PostgreSQL 18.6 that fit a match of one name against many patterns:
  `ltree` 1.3 and `prefix` 1.2.10 (prefix patterns only). `pg_trgm` and `pg_bigm` index
  stored texts for one pattern, the other direction. `rum` and `pgroonga` are not on RDS.
- Each event that can be published has a registered contract, so the system knows every
  subject, event name and version in advance.

## Decision (developer)

1. **Patterns.** A subscription has an `ltree` pattern (`lquery`) for the subject and one
   for the event name. The version stays exact. Examples: `*` matches each name, `order.*`
   matches `order` and each name below it, `order.*{1}` matches one word after `order`,
   `order.created|updated` matches both.
2. **Names.** A subject or event name is words of `a`–`z`, `0`–`9`, `_` and `-`, with single
   spaces. Normalization lowercases it and trims the spaces (ADR D04), and registration
   rejects other characters. The path is the name with each space as a dot, for example
   `order created` is `order.created`.
3. **Routing table.** The matches are resolved at registration, not at publication:
   - "subscription registered" matches its patterns against the registered contracts;
   - "schema registered" matches the new contract against the subscriptions;
   - the removals delete the routes that they made.

   A publication reads its groups with one index lookup on subject, event name and
   version. So a pattern on the subject costs nothing at publication either.
4. **Replay.** The routes are projections of these events, so a replay builds them again.
   "event queued" still records the groups (RFC 0019).
5. **Extension.** `ltree` is added by SOP 0008. It needs no `shared_preload_libraries`.
6. **No migration.** No database is deployed, so the subscription body changes in place
   (ADR A03).

## Benchmark

Before the build is merged, with A-B-A (SOP 0006, ADR A09):

- Publications, regular expressions against the routing table: 1,000 and 10,000
  subscriptions in one subject, with 10, 100 and 1,000 distinct patterns.
- Registration: one contract against 10,000 subscriptions, and one subscription against
  1,000 contracts.

### Result (2026-11-25)

A-B-A, capacity profile, check variant. A is regular expressions (`bench-patterns`), B is
the routing table. Each subject has 100, 1,000 or 10,000 subscriptions that do not match.
Host load was 1.3 to 2.6. Reports: `.agents/benchmarks/capacity/rfc0038-{A1,B,A2}.json`.

| Workload               | Writers   | A1 ev/s         | B ev/s          | A2 ev/s         | B CPU µs/event        | A CPU µs/event           |
| ---------------------- | --------- | --------------- | --------------- | --------------- | --------------------- | ------------------------ |
| publish-fanout         | 1 / 2 / 4 | 97 / 83 / 87    | 145 / 75 / 85   | 98 / 80 / 86    | 3,470 / 6,719 / 6,822 | 5,213 / 6,121 / 6,664    |
| publish-patterns-100   | 1 / 2 / 4 | 336 / 287 / 293 | 486 / 324 / 373 | 335 / 288 / 278 | 1,046 / 1,565 / 2,176 | 1,504 / 1,753 / 2,455    |
| publish-patterns-1000  | 1 / 2 / 4 | 133 / 55 / 43   | 426 / 317 / 491 | 132 / 55 / 42   | 1,196 / 1,593 / 1,328 | 3,796 / 9,274 / 11,927   |
| publish-patterns-10000 | 1 / 2 / 4 | 16 / 7 / 5      | 416 / 344 / 373 | 16 / 7 / 5      | 1,208 / 1,469 / 1,749 | 30,857 / 68,828 / 91,587 |

- **Isolated.** With regular expressions, the lookup costs 0.5 ms at 100 subscriptions, 5 ms
  at 1,000 and 58 ms at 10,000 (one writer). It grows with more writers. With routes, the
  publication cost does not depend on the number of subscriptions.
- **Overall.** B is 1.1 to 1.7 times faster at 100 subscriptions, and 25 to 75 times faster
  at 10,000. Fan-out without patterns is equal within the spread, except one writer, where
  B is faster.
- **Registration.** Not measured in this run. See "Registration cost" below.

## Build plan

| #   | Where                                | Change                                                                                                                 |
| --- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | `sql/0`, SOP 0008                    | The `ltree` extension                                                                                                  |
| 2   | `sql/3`, `sql/9-init.sql`            | The name check and the path conversion. The subscription contract with the two patterns.                               |
| 3   | `lineage/0003`–`0009`                | The pattern columns, the routing table and its projections, and the lookup in place of `list_consumer_groups_of_event` |
| 4   | `tests/`, `qa/`                      | Pattern tests, name rejections, the routes after each event, and the replay                                            |
| 5   | `qa/capacity*.js`                    | The benchmark above                                                                                                    |
| 6   | ADR E01, ADR D04, RFC 0003, SOP 0010 | The decision, the name rules and the subscription syntax                                                               |

## Name check (2026-11-25)

Each subject and event name in `sql/`, `lineage/`, `tests/pgtap/` and `qa/` passes the name
rule after normalization. Only the subscription patterns of the tests change: they are
regular expressions today, such as `^created$`.

## Review of the design (2026-11-25)

| #   | Finding                                                                            | Handling                                                        |
| --- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| R1  | A subscription and a contract registered at the same time miss each other's routes | Both take one advisory lock before they match                   |
| R2  | A removal deleted routes that another subscription also made                       | A route names its subscription. Removals cascade by foreign key |
| R3  | Two spellings of one pattern were two subscriptions                                | Patterns are stored in the canonical `lquery` form              |
| R4  | A wildcard subscription matches only one version                                   | Open, see below                                                 |
| R5  | Matching at registration costs a scan of all contracts or subscriptions            | System subjects get no routes. The benchmark measures the rest  |
| R6  | Projection order between the routes and their sources                              | Table triggers on `consumer_groups` and `event_schemas`         |
| R7  | Long words collide in validator names                                              | Not new. Each word is limited to 255 characters                 |
| R8  | The build plan missed files                                                        | Files covered                                                   |
| R9  | No ADR and no QA check for the extension                                           | ADR A11. QA checks version 1.3                                  |
| R10 | The unit-separator constraints became redundant                                    | Replaced by the name rule                                       |

## Review of the build (2026-11-25)

| #   | Finding                                                                                                     | Handling                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| B1  | Under REPEATABLE READ, the advisory lock does not stop missed routes                                        | One change row replaces the lock. An old snapshot fails with SQLSTATE 40001, and the caller retries. QA check |
| B2  | A subscription and then a contract in one transaction can deadlock with a registration of the same contract | Accepted. PostgreSQL detects it, and the caller retries. It needs both in one transaction                     |
| B3  | An UPDATE of a subscription leaves its routes behind                                                        | Rejected with SQLSTATE 55000                                                                                  |
| B4  | The session check did not shadow the routes                                                                 | It shadows both tables                                                                                        |
| B5  | Tests removed with no replacement                                                                           | Restored: version required, rollback, queued work kept                                                        |
| B6  | The routes key can exceed the size of an index entry                                                        | No primary key. One index for each foreign key                                                                |
| B7  | The capacity seed did not analyze the routes                                                                | Added                                                                                                         |
| B8  | The lock was written in three places                                                                        | One trigger function on both tables                                                                           |
| B9  | SOP 0003 missed the name rule                                                                               | Updated                                                                                                       |
| B10 | `created \| updated` became an invalid pattern                                                              | Spaces next to an operator are dropped                                                                        |

The build supersedes branch `accept-e01`, which is not merged.

## Registration cost (audit B3, 2026-11-29)

The benchmark plan above asked for the registration cost, and it never ran. A registration
matches against each contract or each subscription (ADR E01, R5). Both registrations match:

- "schema registered" matches the new contract against all subscriptions;
- "consumer group subscription registered" matches the new subscription against all contracts.

### Method

`make bench-micro STEP=registration` (SOP 0006, `qa/microbench.js`):

- **Sizes.** 100, 10,000 and 100,000 contracts and as many subscriptions, one database for
  each size, copied from one base in a server of its own. The match reads the whole table,
  so the sizes cannot share one. With `STEP=registration` alone, the main microbenchmark
  server does not start. In a full run, it stays idle while this step runs.
- **Reference and control.** The reference is size 100. The control is a second database of
  size 100, seeded the same way.
- **Operation.** One transaction through the writer entry point
  (`event_streams_insert_with_retry`), with all triggers. The contract registration includes
  the Ajv compilation of its validator. Each operation rolls back, so each sees the
  same seed. The commit is the same at each size, so it is left out.
- **Rounds.** The designs rotate, the two kinds alternate, 5 warm-up rounds, then 40
  measured rounds. The first warm-up round sets the operations of each size, so a round
  lasts about 0.5 s: at least 2 and at most 300 operations. At 100,000 a round is the mean
  of few operations, so its spread is wider than at the smaller sizes.
- **Plans.** The match's scan is recorded as `EXPLAIN (ANALYZE, BUFFERS)` at each size.

### Seed

- **Contracts.** Subject `area-<a> topic-<t>`, event `event-<e>`, version 1.0, with a schema
  of about 400 bytes. 10 events in each subject, 10 subjects in each area, so the area and
  subject wildcards have something to match.
- **Subscriptions.** One for each contract:

  | Share | Patterns                          | Routes each | Why                                                                      |
  | ----- | --------------------------------- | ----------- | ------------------------------------------------------------------------ |
  | 90 %  | exact subject, exact event, `1.*` | 1           | Most consumers handle named events, and follow minor versions (RFC 0039) |
  | 9 %   | exact subject, `*`, `*`           | 10          | A projection of one subject                                              |
  | 1 %   | `area-<a>.*`, `*`, `*`            | 100         | An audit of one area                                                     |

  No subscription matches every subject: it matches every contract, so it grows with the
  size by design.
- **Measured registrations.** A new event in an existing subject: its subject and area
  wildcards match it, 2 routes. A new group with exact patterns for an event that no group
  has: 1 route. So the routes written stay the same at each size, and only the match grows.
- **How.** Triggers are skipped, as in the lifecycle seed, so a seed takes seconds and not one
  match for each row. The seed writes what the projections hold: the stored events, the
  contracts, the allocated versions, the subscriptions, 2.8 routes for each contract and the
  change row. The routes come from the generator. The step then compares them with the real
  match of the triggers: all routes at 100, and three contracts and one subscription of each
  kind at the larger sizes. Each registration is also run once to check its routes. A
  difference stops the run. The seeded contracts have no validator functions. The match
  does not read them. In production, `pg_catalog.pg_proc` holds N of them, which has a
  logarithmic effect on the check for an existing validator and on `CREATE FUNCTION`.

### Limits and decision rule (set before the run)

- **Valid** when, for each kind, the control's median ratio to the reference is from 0.95
  to 1.05. This is wider than the 0.98–1.02 of SOP 0006 for two reasons. Each rolled-back
  contract registration creates and discards a validator function, so the catalog churns
  between rounds. At the large sizes, a round has few operations. The limits below are at
  least 20 % from the expected result. Outside this range, the run is not evidence.
- **Acceptable** when, for each kind:
  1. one registration at 100,000 takes at most 250 ms (median, database at 0.5 CPU). All
     registrations wait for each other on the change row until commit. At 250 ms, a waiting
     registration with the 750 ms lock timeout of SOP 0006 gets through behind two others,
     and a deployment of 100 registrations takes under 30 s. Publications read the routes and
     do not wait. Registrations happen at deployments and for new groups, so a cost per
     registration of this size is acceptable;
  2. the growth is not worse than linear: the median, over the rounds, of (time at 100,000 −
     time at 100) ÷ (time at 10,000 − time at 100) is at most 12, which is 10 with a 20 %
     margin. Subtracting the time at 100 removes the fixed cost, such as the validator
     compilation, which would hide a super-linear match.

  The ratios of 10,000 and 100,000 to 100 are reported with their p25–p75, so the growth is
  visible. They are not limits. The ratio of the plans' execution times, 100,000 to 10,000,
  is reported as information.
- **If 1 fails:** open an item here for an index on the match, and compare candidates in this
  step. For a new subscription, a GiST index on the contracts' paths (`ltree ~ lquery`). For a
  new contract, a column with the literal leading labels of each pattern, so the match reads
  only patterns whose prefix is an ancestor of the path.
- **If 2 fails:** read the plans first. A plan that is not one scan, or buffers that grow
  faster than the size, is a defect to fix before a design change.
- **If both pass:** audit B3 is closed. The cost stays as ADR E01 states it.

Run: `make bench-micro STEP=registration OUTPUT=.agents/benchmarks/micro/rfc0038-registration.json`.

Result (2026-11-29, `micro/rfc0038-registration.json`, commit `97755b5`, host load 2.0–2.3):
valid. Rule 1 fails for a new contract, so this item stays open (see "Open").

| Kind             | Control / 100 | 100     | 10,000  | 100,000 | Growth (rule 2), median (p25–p75) | Rule 1              | Rule 2 |
| ---------------- | ------------- | ------- | ------- | ------- | --------------------------------- | ------------------- | ------ |
| New contract     | 1.005         | 24.6 ms | 47.8 ms | 289 ms  | 10.8 (9.4–12.1)                   | Fails: 289 > 250 ms | Passes |
| New subscription | 1.011         | 0.38 ms | 8.9 ms  | 86.9 ms | 10.5 (9.7–11.1)                   | Passes              | Passes |

- Each match is one scan that removes all but the matched rows: about N rows removed at each
  size. The buffers grow with the size: 9, 119 and 918 for a contract, and 13, 114 and 1,105
  for a subscription.
- The plans' execution time, 100,000 to 10,000, is 24.7 for a contract and 38.0 for a
  subscription. This is information only. The plans ran once each, and rule 2 on the medians
  passes.
- A new contract also has a fixed cost of about 24 ms at every size, for the validator.

### Fix 1: stored lquery columns

The patterns are text, because they are in the primary key and `lquery` has no btree
operator class. So the match for a new contract cast each pattern to `lquery` for each row:
three parses for each subscription, 300,000 at 100,000. Now `consumer_groups` also stores
each pattern as an `lquery`, in a generated column (`subject_lquery`, `event_lquery`,
`version_lquery`). A blank pattern gives NULL, so its constraint still names the problem.
The text columns and the key do not change. Both route triggers read the stored columns,
and the new contract's version is held in a variable, so a generic plan does not cast it
for each row. Same step, same limits.

Why not `lquery` in the key: a key needs a btree operator class with equality, and ltree
gives `lquery` none. A custom operator class needs a superuser, which RDS does not give (ADR
A02). A unique index on the patterns cast to text cannot be the key that the routes' foreign
key references (lineage 0012).

Result (2026-11-29, `micro/rfc0038-registration-lquery.json`, host load 1.9–2.5): valid
(control 0.995 and 1.029). Both rules pass, so audit B3 is closed.

| Kind             | 100     | 10,000  | 100,000 (before Fix 1) | Growth (rule 2)  |
| ---------------- | ------- | ------- | ---------------------- | ---------------- |
| New contract     | 22.0 ms | 25.2 ms | 37.2 ms (289 ms)       | 4.3 (3.1–7.3)    |
| New subscription | 0.45 ms | 9.0 ms  | 87.9 ms (86.9 ms)      | 10.2 (10.1–10.3) |

- The contract match fell from 285 ms to 5.3 ms at 100,000. Most of the 37 ms is the fixed
  cost of the validator, about 22 ms at every size.
- The rows are wider, so the contract scan reads more buffers: 3,040 at 100,000, against
  918 before. The parses cost much more than the width.
- The index on the literal leading labels is not needed at these sizes.

## Open

- **Version rule (R4).** Resolved by RFC 0039: versions are `major.minor`, and the version
  is a pattern too.
