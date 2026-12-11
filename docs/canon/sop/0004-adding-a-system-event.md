# SOP 0004: Adding a system event and its projection

Serves: ADR B01, B02, B04, D02, D04, F01

## Intent

The system's own state must be rebuildable from the log. Each change to it is an
event, and a trigger turns that event into table state.

## Model to copy

The subscription pair on aggregate `system consumer coordination`:
`consumer group subscription registered` and
`consumer group subscription removed`, with body
`{"consumer_group_name", "aggregate", "event", "version"}`.

## Steps

1. **Name it.** The aggregate says what the events are about; the event is named for what
   happened, in the past tense, in normalized, correct English (ADR D04, F01). The body
   carries every value the projection needs, including generated ones such as an allocated
   version. An event on `system consumer coordination` must carry `consumer_group_name` (or
   `consumer_group_names`): the append locks those groups, so events of one group stay in
   commit order. An event without them takes no lock.
   Give it the root of the object that it is about, for example the consumer group name.
   Add it to the table of system roots in RFC 0044 (`docs/canon/rfc`). If a client can
   append it, check that `log_insert_with_retry` gets its root right.
2. **Define its contract.** Append a `contract registered` event for it in `sql/9-init.sql`,
   inside the bootstrap transaction, so an invalid contract stops initialization (ADR B04):

   ```sql
   INSERT INTO log (aggregate, root, event, version, event_body)
     VALUES ('system contract', 'system consumer coordination.consumer group subscription removed.1.0', 'contract registered', '1.0', '{
       "aggregate": "system consumer coordination",
       "event": "consumer group subscription removed",
       "schema": { … }
     }'::JSONB);
   ```

   Do not put `version` in the body. The first contract of a new aggregate also creates its
   partition in the projection `aggregates` (RFC 0055). The system contracts are validated at
   the end of `sql/9-init.sql`. Then the kernel creates the validation trigger, so the lineage events
   are validated when they are appended.
   Require every key, forbid others (`"additionalProperties": false`), and constrain values
   (`minLength`, `minimum`).
3. **Write the projection** as two lineage files (SOP 0011): `function created` for the
   trigger function, then `trigger created` for an AFTER INSERT trigger on `log`,
   limited to the exact event:

   ```sql
   CREATE TRIGGER on_consumer_group_subscription_removed
     AFTER INSERT ON log
     FOR EACH ROW
     WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'consumer group subscription removed')
     EXECUTE FUNCTION on_consumer_group_subscription_removed ();
   ```

   It updates only its own table, in the append's transaction, from `NEW.event_body` alone,
   so a replay reproduces it (ADR B02). Map JSON keys to columns explicitly.
4. **Check its replay order** (ADR B02). The projection may depend only on its own body,
   on events in the same aggregate or consumer group, and on events that the append could
   see. If it needs a value that is decided at append time, such as a selected consumer,
   put that value in the body. Add the dependency as a rule in `qa/replay-order.js`. A
   replay onto a state that already records the event must fail, not skip it.
5. **Normalize as the table does:** `normalize_lowercased_text` for aggregate and group names;
   trimming only for patterns, so their case and escapes keep their meaning.
6. **Decide the no-op cases.** For example, removing a subscription that does not exist
   succeeds without change. Lookups compare stored text with equality.
7. **Keep side effects separate** from the state change, such as notifications, so a
   replay can skip them (ADR B02).
8. **Restrict it.** Give the trigger function no `granted_to`. The structure projection
   revokes it from PUBLIC. It runs in the write helper, with the rights of the log owner, so
   writers need no table privileges. If appending the event is a capability of its own, add
   a role in `sql/0-roles.sql` (ADR C04) and a guard on the event in
   `log_insert_with_retry`, which raises SQLSTATE 42501 for other callers, as for
   "consumer group paced".
9. **Specify and test it:** a feature scenario (SOP 0013), and pgTAP tests for the projection, its
   rollback together with the event, the no-op cases and preserved history.
10. **Prepare the change** (SOP 0005).
