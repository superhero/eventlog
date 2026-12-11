# SOP 0017: Adding an enum or an enum value

Serves: ADR D02, D04, D05

## Intent

An enum is a closed list of fixed values, for example the recovery modes `NO_RECOVERY`,
`ACK_RECOVERY` and `DLQ_RECOVERY` (RFC 0057). The system stores the value, a caller gives it,
an event body holds it, or the metadata of one of our schemas holds it. All enums of the system
use one form, so a reader can tell an enum value from a name at once (developer, 2026-12-09).

## Rules

1. **Write each value in upper snake case:** the letters `A` to `Z`, the digits and `_`. The
   first character is a letter. Examples: `ACK_RECOVERY`, `DLQ_RECOVERY`.
2. **A name is not an enum value.** Aggregate, event, root and group names are in lower case
   with spaces, and the system normalizes them (ADR D04). An enum value is never normalized:
   the system compares it exactly, and refuses `ack_recovery` or `Ack Recovery`.
3. **The rule also covers the metadata of our own schemas.** An `x-` field of
   `config.schema.json` with a closed list of values is an enum too. Example: the kinds of a
   setting are `CALL`, `RUN`, `SCHEDULE`, `SERVER`, `DATABASE` and `PROCESS` (SOP 0016).
4. **Keep the form of a value from another system.** A value that PostgreSQL, libpq, pg_cron
   or another tool defines keeps its form, for example `sslmode` `disable` or the pg_cron
   status `running`. Our code only passes such a value on.

## Steps

1. **Name the values** with rule 1. Use a suffix that names the list when a value alone is not
   clear, for example `_RECOVERY`.
2. **Close the list in each layer** that holds the value:
   - the table: a `CHECK (... IN (...))` constraint;
   - the contract: `"enum": [...]` in its JSON Schema (SOP 0003);
   - the setting: `"enum": [...]` in `config.schema.json` (SOP 0016);
   - the metadata of a schema: the list in the code that reads it and in its lint check, for
     example `kinds` in `src/config/settings.js` and `qa/settings.js`;
   - the SDK: a union type, for example `type RecoveryMode = 'NO_RECOVERY' | 'ACK_RECOVERY'`.
3. **Add the term** to `docs/canon/ubiquitous-language.md`, with the meaning of each value
   (SOP 0014).
4. **For a new value of an existing enum,** change each layer of step 2 together. A contract
   never changes (ADR D02), so register a new contract version. ADR D05 tells if it is a
   major or a minor version. Removing a value is always a major version.
5. **Test each value:** a pgTAP test or a feature scenario for each value, and one test that
   refuses a value with the wrong case.
6. **Run `make check`.**
