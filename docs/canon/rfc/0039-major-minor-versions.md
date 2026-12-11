# RFC 0039: Major and minor contract versions

2026-11-25 · Developer and Claude Code · Outcome: built, ADR D05

Follows RFC 0038, finding R4. A subscription names one exact version, so it misses the
events of a later version.

## Findings

- The system allocates each version: the highest allocated version plus 1, for each subject
  and event name (`event_schemas_next_version`). The number tells nothing about
  compatibility.
- A publisher names the exact version of each event. A new version therefore affects only
  subscribers.
- `ltree` can match versions as paths. `2.*` matches each 2.x version.

## Proposal

1. **Rule.** If each event that is valid in the new version is also valid in the old
   version, the change is minor. Otherwise, it is major.
2. **Format.** `major.minor`, for example `2.1`. No patch: a registered contract never
   changes (ADR D02), and a change that keeps validation the same needs no new contract.
3. **Allocation.** The registration states `"change": "major"` or `"change": "minor"`. The
   system allocates the number as now, under the same lock. The first contract is `1.0`.
4. **Subscriptions.** The version is an `lquery` pattern, as the subject and the event
   name: `2.1`, `2.*` or `*`.

## Risk

A writer that states "minor" for a major change sends events that old consumers cannot
read. A check of the rule is possible for Avro (schema resolution), and for common JSON
Schema keywords. A full check for JSON Schema is not possible.

## Decisions (2026-11-25)

- **Check or trust.** Registration trusts the stated change. A later version without a
  change is rejected. A check can come later, for Avro first (ADR D05).
- **Type.** The version is text in the form `major.minor` everywhere: the log, the keys,
  the entry points, the failure records and the notifications. Callers send `'1.0'`.
- **Validator names.** The major and the minor number are two parts of the name, for
  example `v2_1_created_orders`, so `2.10` and `21.0` get different names.
- **Replay.** A replayed registration must be later than the allocated version, compared
  as numbers.
- **Minor after a removal.** A minor change continues the highest registered major
  version. If 2.0 is removed, a minor change of 1.0 gets 1.1, not 2.1.
- **Subscriptions.** The column is `version_pattern`. A pattern of one label, such as `2`,
  is rejected, because it matches no version. Routes match it against the version
  as a path, at registration, as for the names.

## Alternative

SchemaVer (`MODEL-REVISION-ADDITION`) has a third level for changes that break only some
old events. That level needs a judgment that writers cannot easily make.

## Review of the build (2026-11-25)

| #   | Finding                                                                   | Handling                                                           |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| V1  | The capacity benchmark expected version `1` in the notification           | Fixed: `'1.0'`                                                     |
| V2  | A minor change after a removed major version got the removed major number | Allocation is kept for each major version                          |
| V3  | A replay was checked against the stated change                            | Checked against the allocation of its major version                |
| V4  | A version pattern of one label was accepted and matched nothing           | Rejected                                                           |
| V5  | A version number could overflow an INTEGER                                | At most nine digits for each number                                |
| V6  | A malformed version could find another validator                          | One name function. It gives no name for a malformed version        |
| V7  | The specs had old validator names and messages                            | Updated                                                            |
| V8  | The validator name was derived in three places                            | One function, `event_schemas_validator_name`                       |
| V9  | The version format was repeated in four places                            | One function, `major_minor_version_is_valid`, and the JSON Schemas |

## Benchmark (2026-11-25)

A-B-A, capacity profile. A is main with integer versions, B is this build. Host load was
3.5 to 8.3. Reports: `.agents/benchmarks/capacity/rfc0039-{A1,B,A2}.json`.

| Workload              | Writers   | A1 ev/s         | B ev/s          | A2 ev/s         |
| --------------------- | --------- | --------------- | --------------- | --------------- |
| publish-fanout        | 1 / 2 / 4 | 93 / 79 / 85    | 88 / 78 / 83    | 91 / 77 / 82    |
| publish-patterns-100  | 1 / 2 / 4 | 413 / 307 / 373 | 399 / 312 / 360 | 417 / 321 / 356 |
| publish-patterns-1000 | 1 / 2 / 4 | 421 / 321 / 363 | 381 / 337 / 373 | 374 / 346 / 354 |

B is within the spread of A1 and A2, except one writer on fan-out and on 100 patterns,
where B is 3 to 5 % slower. That difference is near the noise at this host load.
