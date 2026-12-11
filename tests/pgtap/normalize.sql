BEGIN;
SELECT
  plan (10);
-- A test has one connection, so each consumer is a stand-in connection (ADR B05).
-- qa stand-in connections: each points at a server process, so it stays open (RFC 0026).
WITH a AS
(
  SELECT
    s.pid,
    s.backend_start,
    pg_catalog.row_number() OVER (ORDER BY s.backend_type DESC, s.pid) AS n
  FROM
    pg_catalog.pg_stat_activity AS s
  WHERE
    s.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')
)
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
SELECT
  t.id::UUID,
  a.pid,
  a.backend_start,
  SESSION_USER
FROM
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000b1'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
SELECT
  results_eq ($$SELECT normalize_lowercased_text('Order  Created')$$, ARRAY['order created']::TEXT[], 'collapse two internal spaces');
SELECT
  results_eq ($$SELECT normalize_lowercased_text(E'\t  Order    Created \n')$$, ARRAY['order created']::TEXT[], 'combine trimming, lowercasing and repeated-space collapse');
SELECT
  results_eq ($$SELECT normalize_lowercased_text(NULL)$$, ARRAY[NULL]::TEXT[], 'preserve SQL NULL');
SELECT
  results_eq ($$SELECT normalize_lowercased_text(E' \t\n ')$$, ARRAY['']::TEXT[], 'whitespace-only input remains empty');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', ' QA  Spacing '::TEXT, 'event', ' Order  Created '::TEXT, 'schema', '{"type":"object"}'::JSONB));
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa spacing'::TEXT, 'event', 'order created'::TEXT, 'change', 'major'::TEXT, 'schema', '{"type":"object"}'::JSONB));
SELECT
  results_eq ($$SELECT version::TEXT FROM contract WHERE aggregate = 'qa spacing' AND event = 'order created' ORDER BY version$$, ARRAY['1.0', '2.0'], 'equivalent contract keys share version allocation');
CALL log_insert ('system consumer coordination', 'qa billing', 'consumer registered', '1.0', '{"consumer_group_name":" QA  Billing ","consumer_id":"00000000-0000-0000-0000-0000000000b1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000b1');
SELECT
  results_eq ($$SELECT consumer_group_name FROM consumers WHERE consumer_group_name = 'qa billing'$$, ARRAY['qa billing']::TEXT[], 'consumer registration normalizes repeated spaces');
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES (' QA  Billing ', ' QA  Spacing ', ' Order  Created ', '1.0');
SELECT
  results_eq ($$SELECT aggregate_pattern, event_pattern FROM consumer_groups WHERE consumer_group_name = 'qa billing'$$, $$VALUES ('qa.spacing', 'order.created')$$, 'subscription patterns are lowercased, trimmed, and their spaces become dots');
-- An aggregate or event is words of letters, digits, "_" and "-", so it is an ltree path
-- (RFC 0038).
SELECT
  throws_ok ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"orders.eu","event":"created","schema":{}}'::JSONB)$$, '23514', 'new row for relation "contract" violates check constraint "contract_aggregate_words"', 'an aggregate with a dot is rejected');
SELECT
  throws_ok ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"orders","event":"order''s note","schema":{}}'::JSONB)$$, '23514', 'new row for relation "contract" violates check constraint "contract_event_words"', 'an event with an apostrophe is rejected');
SELECT
  throws_ok ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'orders', 'event', pg_catalog.repeat('a', 256), 'schema', '{}'::JSONB))$$, '23514', NULL, 'a word of more than 255 characters is rejected');
SELECT
  finish ();
ROLLBACK;
