BEGIN;
SELECT
  plan (22);
-- The projection aggregates: one row for each event, with a list partition for each
-- aggregate, which the registration of the first contract of the aggregate creates (RFC
-- 0055).
-- The partition of an aggregate, or NULL.
CREATE FUNCTION pg_temp.qa_partition (aggregate TEXT)
  RETURNS REGCLASS
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.to_regclass (pg_catalog.format('aggregate_partitions.%I', aggregate_partition_name ($1)));
$$;
CREATE FUNCTION pg_temp.qa_partition_count ()
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.count(*)
  FROM
    pg_catalog.pg_partition_tree ('aggregates') AS t
WHERE
  t.isleaf;
$$;
-- The table
SELECT
  ok
  (
    (
      SELECT
        p.partstrat = 'l'
        AND p.partdefid = 0
        AND pg_catalog.pg_get_partkeydef (p.partrelid) = 'LIST (aggregate)'
      FROM
        pg_catalog.pg_partitioned_table AS p
      WHERE
        p.partrelid = 'aggregates'::REGCLASS
    ), 'the projection has a list partition for each aggregate, and no default partition'
  );
SELECT
  results_eq ($$SELECT pg_catalog.pg_get_constraintdef(k.oid) FROM pg_catalog.pg_constraint AS k WHERE k.conrelid = 'aggregates'::REGCLASS AND k.contype = 'p'$$, ARRAY['PRIMARY KEY (aggregate, root, event_id)'], 'the primary key is the aggregate, the root and the event ID');
SELECT
  is_empty ($$SELECT DISTINCT c.aggregate FROM contract AS c WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_class AS p WHERE p.oid = pg_temp.qa_partition (c.aggregate) AND pg_catalog.pg_get_expr(p.relpartbound, p.oid) = pg_catalog.format('FOR VALUES IN (%L)', c.aggregate))$$, 'each aggregate with a contract has its partition, also each system aggregate of the setup');
SELECT
  is_empty ($$SELECT t.relid FROM pg_catalog.pg_partition_tree ('aggregates') AS t JOIN pg_catalog.pg_class AS c ON c.oid = t.relid WHERE t.isleaf AND (c.relnamespace <> 'aggregate_partitions'::REGNAMESPACE OR c.relowner <> 'owner_log'::REGROLE)$$, 'each partition is in the schema aggregate_partitions, and the owner owns it');
SELECT
  ok
  (
    NOT EXISTS
    (
      SELECT
      FROM
        log AS l
      WHERE
        NOT EXISTS
        (
          SELECT
          FROM
            aggregates AS a
          WHERE
            a.aggregate = l.aggregate
            AND a.root = l.root
            AND a.event_id = l.event_id
        )
    )
        AND
        (
          SELECT
            pg_catalog.count(*)
          FROM
            aggregates
        ) =
        (
            SELECT
              pg_catalog.count(*)
            FROM
              log
        ),
            'each event of the log has one row, also each event of the setup'
  );
-- The names of the partitions
SELECT
  results_eq ($$SELECT aggregate_partition_name ('qa aggregates'), pg_catalog.length (aggregate_partition_name (pg_catalog.repeat('a', 200) || ' b'))$$, $$VALUES ('qa_aggregates_' || pg_catalog.left (pg_catalog.md5('qa aggregates'), 8), 44)$$, 'a partition name is the aggregate with "_" for other characters, and a hash, at most 44 characters');
SELECT
  ok (aggregate_partition_name ('qa-x') <> aggregate_partition_name ('qa_x'),
    'two aggregates that differ only in punctuation get different partition names');
-- A registration
CREATE TEMPORARY TABLE qa_partitions AS
SELECT
  pg_temp.qa_partition_count () AS n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":" QA Aggregates ","event":"created","schema":{"type":"object"}}'::JSONB);
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.pg_get_expr(c.relpartbound, c.oid)
        COLLATE "C"
      FROM
        pg_catalog.pg_class AS c
      WHERE
        c.oid = pg_temp.qa_partition ('qa aggregates')
    ),
      'FOR VALUES IN (''qa aggregates'')',
      'the first contract of an aggregate creates its partition, for the normalized aggregate'
  );
SELECT
  lives_ok ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa aggregates","event":"updated","schema":{"type":"object"}}'::JSONB)$$, 'a second contract of the aggregate is registered');
SELECT
  results_eq ($$SELECT pg_temp.qa_partition_count () - q.n FROM qa_partitions AS q$$, ARRAY[1::BIGINT], 'the second contract of the aggregate does not create a second partition');
-- The appends: a single append and a batch
CALL log_insert ('qa aggregates', 'r1', 'created', '1.0', '{}'::JSONB);
CALL log_insert_batch_with_retry ('qa aggregates', ARRAY['r2', 'r1'], 'updated', '1.0', ARRAY['{}', '{}']::JSONB[], NULL);
SELECT
  results_eq ($$SELECT a.root, a.event_id FROM aggregates AS a WHERE a.aggregate = 'qa aggregates' ORDER BY a.root, a.event_id$$, $$SELECT l.root, l.event_id FROM log AS l WHERE l.aggregate = 'qa aggregates' ORDER BY l.root, l.event_id$$, 'a single append and a batch add one row for each event');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM aggregates AS a WHERE a.aggregate = 'qa aggregates' AND a.tableoid = pg_temp.qa_partition ('qa aggregates')$$, ARRAY[3::BIGINT], 'the rows are in the partition of the aggregate');
-- The reads use the projection, not the log.
SELECT
  results_eq ($$SELECT r.root, r.last_event FROM aggregate_read_roots ('qa aggregates') AS r$$, $$VALUES ('r1', 'updated'), ('r2', 'updated')$$, 'the roots come from the projection, in root order, with their last event');
DELETE FROM aggregates AS a
WHERE a.aggregate = 'qa aggregates'
  AND a.root = 'r2';
SELECT
  results_eq ($$SELECT r.root FROM aggregate_read_roots ('qa aggregates') AS r UNION ALL SELECT e.event FROM aggregate_read_events ('qa aggregates', 'r2') AS e$$, ARRAY['r1'], 'a root without rows in the projection has no roots row and no timeline');
SELECT
  throws_ok ($$SELECT * FROM aggregate_read_roots ('System Login', after_root => 'a')$$, '42501', NULL, 'the roots of the profiles of the logins stay private');
-- A failed registration, a removal and a name that another table holds
SELECT
  throws_like ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa aggregates broken","event":"created","schema":{"type":"not-a-type"}}'::JSONB)$$, '%invalid schema%', 'a contract with an unusable schema is rejected');
SELECT
  ok (pg_temp.qa_partition ('qa aggregates broken') IS NULL, 'a rejected registration leaves no partition');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa aggregates removed","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa aggregates removed","event":"created","version":"1.0"}'::JSONB);
SELECT
  ok
  (
    pg_temp.qa_partition ('qa aggregates removed') IS NOT NULL
    AND NOT EXISTS
    (
      SELECT
      FROM
        contract AS c
      WHERE
        c.aggregate = 'qa aggregates removed'
    ), 'the partition stays when the last contract of the aggregate is removed'
  );
DO $$
BEGIN
  EXECUTE pg_catalog.format('CREATE TABLE aggregate_partitions.%I (n INTEGER)', aggregate_partition_name ('qa aggregates taken'));
END;
$$;
SELECT
  throws_ok ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa aggregates taken","event":"created","schema":{"type":"object"}}'::JSONB)$$, '42P07', NULL, 'a partition name that another table holds rejects the registration');
-- The privileges
SELECT
  ok (NOT pg_catalog.has_function_privilege('public', 'project_aggregates()', 'EXECUTE')
    AND NOT pg_catalog.has_function_privilege('public', 'contract_aggregate_partition_create()', 'EXECUTE')
    AND NOT pg_catalog.has_function_privilege('public', 'aggregate_partition_name(TEXT)', 'EXECUTE'),
    'the routines of the projection are private');
SELECT
  is_empty ($$SELECT r.role, t.relid, p.privilege FROM pg_catalog.unnest(ARRAY['public', 'writer_log', 'publisher_log', 'reader_log', 'reader_consumer_queue', 'reader_aggregate', 'reader_statistics', 'reader_structure', 'deriver_log', 'indexer_log', 'limiter_consumer_group', 'pacer_consumer_group', 'scheduler_log', 'writer_profile', 'writer_setting']) AS r (role) CROSS JOIN pg_catalog.pg_partition_tree ('aggregates') AS t CROSS JOIN pg_catalog.unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p (privilege) WHERE pg_catalog.has_table_privilege(r.role, t.relid, p.privilege)$$, 'no role has a privilege on the projection or on a partition, not PUBLIC and not a permission role');
SELECT
  is_empty ($$SELECT r.role FROM pg_catalog.unnest(ARRAY['public', 'writer_log', 'publisher_log', 'reader_log', 'reader_aggregate', 'deriver_log']) AS r (role) WHERE pg_catalog.has_schema_privilege(r.role, 'aggregate_partitions', 'USAGE') OR pg_catalog.has_schema_privilege(r.role, 'aggregate_partitions', 'CREATE')$$, 'no role can use the schema of the partitions or create in it');
SELECT
  finish ();
ROLLBACK;
