BEGIN;
SELECT
  plan (31);
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":" QA  Lifecycle ","event":" Created ","schema":{"type":"integer"}}'::JSONB)$$, 'a contract registered event registers a contract');
SELECT
  ok (to_regprocedure ('contract_validator_functions.v1_0_created_qalifecycle(jsonb)') IS NOT NULL, 'the projection creates the validator');
SELECT
  results_eq ($$SELECT event_body FROM log WHERE aggregate = 'system contract' AND event = 'contract registered' AND event_body ->> 'aggregate' = 'qa lifecycle'$$, ARRAY['{"aggregate":"qa lifecycle","event":"created","version":"1.0","format":"json-schema","schema":{"type":"integer"}}'::JSONB], 'the stored event carries normalized keys, the allocated version and the format');
SELECT
  lives_ok ($$CALL contract_validate('qa lifecycle', 'created', '1.0', '1'::JSONB)$$, 'warm the validator cache');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lifecycle","event":"created","version":"7.0","schema":{}}'::JSONB, NULL)$$, '%version is allocated%', 'a caller-supplied version is rejected');
SELECT
  throws_like ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lifecycle","event":"created","version":"1.0","schema":{}}'::JSONB)$$, '%version 1.0 of qa lifecycle/created is already allocated%', 'a replay onto a state that records the version fails');
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa replay","event":"created","version":"3.0","format":"json-schema","schema":{}}'::JSONB)$$, 'a replay registers the stored version when the state does not record it');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa replay","event":"created","change":"major","schema":{}}'::JSONB);
SELECT
  results_eq ($$SELECT version::TEXT FROM contract WHERE aggregate = 'qa replay' ORDER BY 1$$, ARRAY['3.0', '4.0'], 'allocation continues after the replayed version');
SELECT
  throws_like ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lifecycle","event":"invalid","schema":{"type":"not-a-type"}}'::JSONB)$$, '%invalid schema%', 'an unusable contract rejects the registration');
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lifecycle","event":"created","change":"major","schema":{"type":"string"}}'::JSONB)$$, 'register a second version');
SELECT
  throws_like ($$UPDATE contract SET schema = '{}'::JSONB WHERE aggregate = 'qa lifecycle'$$, '%cannot be changed%', 'contracts cannot be updated');
SELECT
  throws_like ($$DELETE FROM contract WHERE aggregate = 'qa lifecycle'$$, '%cannot be deleted directly%', 'contracts cannot be deleted directly');
-- plv8 keeps one context for each role. The system validates as the owner (RFC 0049), so the
-- cache checks run as the owner too.
SET LOCAL ROLE owner_log;
SELECT
  lives_ok ($$CALL contract_validate('qa lifecycle', 'created', '2.0', '"warm"'::JSONB)$$, 'warm the second validator cache');
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"QA Lifecycle","event":"Created","version":"2.0"}'::JSONB)$$, 'a contract removed event removes an unused contract');
SELECT
  ok (to_regprocedure ('contract_validator_functions.v2_0_created_qalifecycle(jsonb)') IS NULL, 'removal drops the persisted validator');
SELECT
  throws_like ($$CALL contract_validate('qa lifecycle', 'created', '2.0', '"removed"'::JSONB)$$, '%no contract%', 'removal clears the cached reference in this session');
RESET ROLE;
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lifecycle","event":"created","change":"major","schema":{"type":"boolean"}}'::JSONB)$$, 'register after a removal');
SELECT
  results_eq ($$SELECT version::TEXT FROM contract WHERE aggregate = 'qa lifecycle' AND event = 'created' ORDER BY version$$, ARRAY['1.0', '3.0'], 'a removed version is never reused');
-- A change is minor if each new event is valid in the last version (RFC 0039).
SELECT
  throws_like ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lifecycle","event":"created","schema":{"const":true}}'::JSONB)$$, '%must state the change%', 'a later version needs the change');
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lifecycle","event":"created","change":"minor","schema":{"const":true}}'::JSONB)$$, 'register a minor change');
SELECT
  results_eq ($$SELECT version::TEXT FROM contract WHERE aggregate = 'qa lifecycle' AND event = 'created' ORDER BY version$$, ARRAY['1.0', '3.0', '3.1'], 'a minor change raises the minor number of the last version');
-- A minor change continues the highest registered major version, also after a removal.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lines","event":"created","schema":{}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lines","event":"created","change":"major","schema":{}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa lines","event":"created","version":"2.0"}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lines","event":"created","change":"minor","schema":{}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa lines","event":"created","change":"major","schema":{}}'::JSONB);
SELECT
  results_eq ($$SELECT version::TEXT FROM contract WHERE aggregate = 'qa lines' ORDER BY 1$$, ARRAY['1.0', '1.1', '3.0'], 'a minor change after a removed major version continues 1.x, and the next major skips the removed 2.0');
-- A replay is checked against the allocation, not against a change.
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa replay","event":"created","version":"1.5","format":"json-schema","schema":{}}'::JSONB)$$, 'a replay without a change registers an unallocated version');
SELECT
  throws_like ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa replay","event":"created","version":"1.2","format":"json-schema","schema":{}}'::JSONB)$$, '%version 1.2 of qa replay/created is already allocated%', 'a replay of a lower minor version of an allocated major version fails');
SELECT
  throws_like ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa replay","event":"created","version":"3000000000.0","schema":{}}'::JSONB)$$, '%is not major.minor%', 'a version number too large for an integer is rejected');
SELECT
  throws_like ($$CALL contract_validate('qa lifecycle', 'created', '1.0.0', '1'::JSONB)$$, '%no contract%', 'a version that is not major.minor has no contract');
SELECT
  throws_like ($$CALL log_insert('qa lifecycle', '1', 'created', '1.0', '1'::JSONB);
    CALL log_insert('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa lifecycle","event":"created","version":"1.0"}'::JSONB)$$, '%violates foreign key%', 'a contract that events use cannot be removed');
SELECT
  ok (NOT has_function_privilege('publisher_log', 'contract_validator_create()', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'contract_validator_delete()', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'on_contract_registered()', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'contract_next_version(TEXT,TEXT,TEXT)', 'EXECUTE'),
    'lifecycle functions retain private execution permissions');
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa c","event":"ab","schema":{"type":"integer"}}'::JSONB)$$, 'register event "ab" in aggregate "qa c"');
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"bqa c","event":"a","schema":{"type":"string"}}'::JSONB)$$, 'event "a" in aggregate "bqa c" gets its own validator, because a separator marks each boundary');
SELECT
  ok (to_regprocedure ('contract_validator_functions.v1_0_ab_qac(jsonb)') IS NOT NULL
    AND to_regprocedure ('contract_validator_functions.v1_0_a_bqac(jsonb)') IS NOT NULL,
    'each name separates the major and minor version, the event and the aggregate with an underscore');
SELECT
  finish ();
ROLLBACK;
