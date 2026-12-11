# RFC 0007: Ajv error reporting

2026-11-09 · Developer and Claude Code

- **Finding:** `allErrors: true` lets a large invalid payload produce a huge error list.
- **Developer:** full diagnostics are wanted. Asked for an alternative.
- **Proposal:** Ajv cannot deduplicate errors. Keep `allErrors`, report the first N errors
  plus a count of the rest, and bound payload size.
- **Developer (2026-11-18):** show distinct errors, not only the first ones. Put higher
  levels before deeper ones.
- **Outcome:** keep `allErrors`. Group the errors by kind: the same schema rule and message,
  at any position (Avro: the same message). List each kind once, at its first position,
  with a count. Order by depth in the event, then by first appearance. List at most 10
  kinds, then "and K more kinds". One error keeps the short form. Example:
  `100 errors of 6 kinds: event/items/0/a must be string (50 times); ...`
- Depth is a guide only: Ajv does not check inside a value of the wrong type, so a shallow
  error does not cause the deeper ones.
- Tests: `tests/pgtap/schema-validation-errors.sql`. The old code fails 4 of its 5 tests.
- Open: a limit on the body size, which would also bound the validation cost. See RFC 0034.
