BEGIN;
SELECT
  plan (5);
-- The message groups errors by kind: the same schema rule and message, at any position. The
-- shallowest kinds come first, then the first to appear. At most 10 kinds are listed (RFC
-- 0007).
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-validation-errors","event":"items","schema":{"type":"object","properties":{"items":{"type":"array","items":{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"},"c":{"type":"string"},"d":{"type":"string"},"e":{"type":"string"},"f":{"type":"string"}}}}}}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-validation-errors","event":"depths","schema":{"type":"object","properties":{"deep":{"type":"object","properties":{"x":{"type":"object","properties":{"y":{"type":"string"}}}}},"shallow":{"type":"string"}}}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-validation-errors","event":"many","schema":{"type":"object","properties":{"n":{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}}},"p01":{"type":"string"},"p02":{"type":"string"},"p03":{"type":"string"},"p04":{"type":"string"},"p05":{"type":"string"},"p06":{"type":"string"},"p07":{"type":"string"},"p08":{"type":"string"},"p09":{"type":"string"},"p10":{"type":"string"}}}}'::JSONB);
-- 50 items with a wrong `a`. The first 10 also have a wrong `b` to `f`: 100 errors, 6 kinds.
SELECT
  throws_ok
  (
    pg_catalog.format
    (
      'CALL contract_validate (%L, %L, ''1.0'', %L::JSONB)', 'qa-validation-errors', 'items',
      (
        SELECT
          jsonb_build_object('items', jsonb_agg(
              CASE WHEN n <= 10 THEN
                '{"a":1,"b":1,"c":1,"d":1,"e":1,"f":1}'::JSONB
              ELSE
                '{"a":1}'::JSONB
              END ORDER BY n))
        FROM generate_series(1, 50) AS n
      )
    ), 'invalid contract qa-validation-errors/items/1.0: 100 errors of 6 kinds: event/items/0/a must be string (50 times); event/items/0/b must be string (10 times); event/items/0/c must be string (10 times); event/items/0/d must be string (10 times); event/items/0/e must be string (10 times); event/items/0/f must be string (10 times)', 'each kind is listed once, with its count and its first position'
  );
SELECT
  throws_ok ($$CALL contract_validate ('qa-validation-errors', 'depths', '1.0', '{"deep":{"x":{"y":1}},"shallow":1}'::JSONB)$$, 'invalid contract qa-validation-errors/depths/1.0: 2 errors of 2 kinds: event/shallow must be string; event/deep/x/y must be string', 'a shallow kind comes before a deeper kind that appears first');
SELECT
  throws_ok ($$CALL contract_validate ('qa-validation-errors', 'many', '1.0', '{"n":{"a":1,"b":1},"p01":1,"p02":1,"p03":1,"p04":1,"p05":1,"p06":1,"p07":1,"p08":1,"p09":1,"p10":1}'::JSONB)$$, 'invalid contract qa-validation-errors/many/1.0: 12 errors of 12 kinds: event/p01 must be string; event/p02 must be string; event/p03 must be string; event/p04 must be string; event/p05 must be string; event/p06 must be string; event/p07 must be string; event/p08 must be string; event/p09 must be string; event/p10 must be string; and 2 more kinds', 'over 10 kinds, the 10 shallowest are listed and the rest are counted');
SELECT
  throws_ok ($$CALL contract_validate ('qa-validation-errors', 'depths', '1.0', '{"shallow":1}'::JSONB)$$, 'invalid contract qa-validation-errors/depths/1.0: event/shallow must be string', 'one error gives a short message');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-validation-errors'::TEXT, 'event', 'avro'::TEXT, 'schema', '{"type":"array","items":"int"}'::JSONB, 'format', 'avro'));
SELECT
  throws_ok ($$CALL contract_validate ('qa-validation-errors', 'avro', '1.0', '["a","b",3]'::JSONB)$$, 'invalid contract qa-validation-errors/avro/1.0: 2 errors of 1 kind: event/0 must match Avro int (2 times)', 'Avro errors are grouped by their message');
SELECT
  finish ();
ROLLBACK;
