BEGIN;
SELECT
  plan (9);
-- The index builder gives the definition of each item of its group to pg_cron, which runs it
-- as the owner (RFC 0031). So the group "index builder" is reserved for the system: no client
-- registers a subscription or a consumer of it, and the builder runs only "concurrent index
-- scheduled" (ADR C04, review R2 of RFC 0057).
CREATE ROLE qa_builder_writer NOLOGIN IN ROLE writer_log;
CREATE ROLE qa_builder_publisher NOLOGIN IN ROLE publisher_log;
-- Runs the statement as the role. Returns the SQLSTATE, or NULL if the call did not fail.
CREATE FUNCTION pg_temp.qa_as (role_name TEXT, statement TEXT)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  state TEXT;
BEGIN
  EXECUTE pg_catalog.format('SET SESSION AUTHORIZATION %I', role_name);
  EXECUTE statement;
  RESET SESSION AUTHORIZATION;
  RETURN NULL;
EXCEPTION
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS state = returned_sqlstate;
    RETURN state;
END;
$$;
SELECT
  IS (pg_temp.qa_as ('qa_builder_writer', $$CALL log_insert_with_retry ('system consumer coordination', 'index builder', 'consumer group subscription registered', '1.0', '{"consumer_group_name":" Index  Builder ","aggregate":"qa-builder","event":"created","version":"1.0"}'::JSONB, NULL)$$),
    '42501',
    'a writer cannot register a subscription of the group index builder, also with another case and spaces');
SELECT
  IS (pg_temp.qa_as ('qa_builder_publisher', $$CALL log_insert_with_retry ('system consumer coordination', 'index builder', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"index builder","aggregate":"qa-builder","event":"created","version":"1.0"}'::JSONB, NULL)$$),
    '42501',
    'a publisher cannot register a subscription of the group index builder');
SELECT
  IS (pg_temp.qa_as ('qa_builder_writer', $$CALL log_insert_batch_with_retry ('system consumer coordination', ARRAY['index builder'], 'consumer group subscription registered', '1.0', ARRAY['{"consumer_group_name":"index builder","aggregate":"qa-builder","event":"created","version":"1.0"}']::JSONB[], NULL)$$),
    '42501',
    'the batch append refuses a subscription of the group index builder');
SELECT
  IS (pg_temp.qa_as ('qa_builder_publisher', $$CALL consumers_register_with_retry (' INDEX builder', NULL)$$),
    '42501',
    'a publisher cannot register a consumer of the group index builder');
SELECT
  IS (pg_temp.qa_as ('qa_builder_writer', $$CALL consumers_register_with_retry ('index builder', NULL)$$),
    '42501',
    'a writer cannot register a consumer of the group index builder');
-- The group has no subscription: the system queues its work directly. So a row of the group
-- in consumer_groups can only come from a client, also from an earlier session.
SELECT
  is_empty ($$SELECT FROM consumer_groups WHERE consumer_group_name = 'index builder'$$, 'the group index builder has no subscription');
-- Work that is not an index build reaches the group only if a check fails. The test queues
-- it as the setup administrator, and runs the builder as the owner, as pg_cron does. This
-- path returns before the first commit of the builder.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-builder","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('qa-builder', '1', 'created', '1.0', '{"definition":"ALTER ROLE owner_log CREATEROLE"}'::JSONB);
CREATE TEMPORARY TABLE qa_foreign AS
SELECT
  e.event_id
FROM
  log AS e
WHERE
  e.aggregate = 'qa-builder';
DO $$
DECLARE
  foreign_id NUMERIC :=
  (
    SELECT
      f.event_id
    FROM
      qa_foreign AS f
  );
  queued NUMERIC;
BEGIN
  CALL log_insert ('system consumer coordination', foreign_id::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (foreign_id), 'aggregate', 'qa-builder', 'consumer_group_names', '["index builder"]'::JSONB), queued);
END;
$$;
SELECT
  IS (pg_temp.qa_as ('owner_log', $$CALL concurrent_indexes_build ()$$), NULL, 'the builder runs with work that is not an index build');
SELECT
  results_eq ($$SELECT q.consumer_id IS NOT NULL, q.consumer_confirmed_queued_event IS NULL, q.consumer_dead_lettered_queued_event IS NOT NULL FROM consumer_queues AS q JOIN qa_foreign AS f USING (event_id) WHERE q.consumer_group_name = 'index builder'$$, $$VALUES (TRUE, TRUE, TRUE)$$, 'the builder dead-letters work that is not an index build, unconfirmed');
SELECT
  is_empty ($$SELECT FROM cron.job AS j JOIN qa_foreign AS f ON j.jobname = 'index build ' || f.event_id::TEXT$$, 'the builder gives no job to pg_cron for that work');
SELECT
  finish ();
ROLLBACK;
