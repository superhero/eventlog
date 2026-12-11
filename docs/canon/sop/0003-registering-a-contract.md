# SOP 0003: Registering or changing a contract

Serves: ADR D01, D02, D03, D04, E01

## Intent

A contract defines what every event of an aggregate, event and version looks like.
Stored events must always match the contract they were validated against.

## Steps

1. **Never edit a registered contract** (ADR D02). The table rejects UPDATE and direct
   DELETE. A changed contract is a new version of the same aggregate and event. Versions
   are `major.minor`, start at `1.0` and are allocated for you (ADR D05). For a later
   version, add `"change": "minor"` if each new event is valid in the last version.
   Otherwise, add `"change": "major"`. Registration rejects a later version without it.
2. **Name it** after what happened, in the past tense, under an aggregate named for what the events
   are about (ADR F01). **Use normalized names** (ADR D04): words of `a`–`z`, `0`–`9`, `_` and `-`,
   with single spaces, for example `order` / `line item added`. Registration lowercases and trims
   the names, and rejects other characters, such as a dot. Events must then use exactly those
   names, or they match no contract.
3. **Choose the format** (ADR D01). JSON Schema (draft 2020-12) is the default. Register
   the contract by appending `contract registered` to aggregate `system contract`, with the writer
   or the publisher role. Set `format` to `avro` for Avro. Pass `NULL` as the root: the
   system sets it to `aggregate.event.version`, for example `order.created.1.0` (RFC 0044):

   ```sql
   CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0',
     '{"aggregate": "order", "event": "created", "schema": {"type": "object"}}'::JSONB, NULL);
   CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0',
     '{"aggregate": "order", "event": "counted", "format": "avro", "schema": "int"}'::JSONB, NULL);
   ```

   A contract of a system aggregate (`aggregate_is_system`) is rejected with SQLSTATE
   42501. The system contracts come only
   from `sql/9-init.sql` (RFC 0032).

   Do not put `version` in the body. The system allocates the next version and writes it,
   with the normalized names and the format, into the stored event. A failure raises an
   error (SOP 0009). To read the allocated version, use a login with
   `reader_log`:

   ```sql
   SELECT event_body -> 'version' FROM event_read ('<returned event_id>');
   ```

4. **Decide if the event is idempotent** (RFC 0057). Add `"idempotent": true` when each root
   must have at most one event of this aggregate and event name, for example the first event
   of a workflow that a producer can send again:
   - An append to a root that already has the event, in any version, is skipped. It is not
     published, and the call returns the ID of the event that exists, with no error.
   - In a batch, each item follows the rule. Two equal items give the ID of the first.
   - The check runs under the lock of the aggregate, so two concurrent appends store one
     event. It needs READ COMMITTED (SQLSTATE 25000, ADR C02).
   - The property belongs to the aggregate and the event name, in all versions. Without it,
     a new version takes the value of the registered versions, or `false` when none is
     registered. A different value is rejected (SQLSTATE 22023). To change it, remove all
     versions, then register again.
5. **For Avro, write payloads in Avro's JSON encoding**, stored as JSONB:
   - unions are tagged, `{"string": "x"}`, except `null`;
   - bytes and fixed are strings of code points 0–255;
   - undeclared record fields are accepted, defaults are not written into the payload;
   - `long` is limited by JavaScript number precision.

   Details and examples: `tests/avro-schema-validation.feature`.
6. **Check that it compiles.** Registration rejects a contract that cannot be compiled, and
   asynchronous JSON Schemas (ADR D03). Fix it and register again.
7. **Move the producers** to the new version when they are ready. Stored events keep their
   version and stay valid.
8. **Move the subscriptions.** A subscription has an `lquery` pattern for the aggregate, the
   event and the version (ADR E01, ADR A11, RFC 0038). A pattern such as `2.*` already
   matches each 2.x version. For a new major version, subscribe each consuming group to it
   by appending a subscription event:

   ```sql
   CALL log_insert_with_retry('system consumer coordination', 'billing',
     'consumer group subscription registered', '1.0',
     '{"consumer_group_name": "billing", "aggregate": "order", "event": "created", "version": "2.0"}'::JSONB, NULL);
   ```

   The pattern syntax is in SOP 0010, step 4. Once the old version is no longer produced,
   append the same body as `consumer group subscription removed`. The removal compares the
   patterns after normalization, so spaces and dots that normalize to the same pattern
   match.
9. **Remove the old version** only when no event uses it. Append `contract removed`:

   ```sql
   CALL log_insert_with_retry('system contract', NULL, 'contract removed', '1.0',
     '{"aggregate": "order", "event": "created", "version": "1.0"}'::JSONB, NULL);
   ```

   If an event uses the version, the append fails with a foreign key error. A removed
   version number is never allocated again. A removal of a version that does not exist
   fails.
10. **Test it** with valid and invalid payloads in `tests/pgtap/`, then prepare the change
   (SOP 0005).
