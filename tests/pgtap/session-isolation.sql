BEGIN;
SELECT
  plan (4);
SELECT
  is_empty ($$SELECT p.oid::REGPROCEDURE FROM pg_catalog.pg_proc AS p WHERE p.pronamespace = 'public'::REGNAMESPACE AND p.prosecdef AND NOT COALESCE('search_path=public, pg_temp' = ANY (p.proconfig), FALSE)$$, 'every owner-rights routine resolves names through a fixed path, with pg_temp last');
SELECT
  is_empty ($$SELECT p.oid::REGPROCEDURE FROM pg_catalog.pg_proc AS p WHERE p.pronamespace = 'public'::REGNAMESPACE AND p.prosecdef AND NOT COALESCE('jit=off' = ANY (p.proconfig), FALSE)$$, 'every owner-rights routine runs without JIT, whatever the session sets (RFC 0042)');
SELECT
  ok
  (
    (
      SELECT
        COUNT(*)
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.pronamespace = 'public'::REGNAMESPACE
        AND p.prosecdef
    ) >= 8,
      'the entry points and helpers are owner-rights routines'
  );
SELECT
  ok (NOT has_schema_privilege('writer_log', 'public', 'CREATE')
    AND NOT has_schema_privilege('publisher_log', 'public', 'CREATE')
    AND NOT has_schema_privilege('reader_log', 'public', 'CREATE'),
    'permission roles cannot create objects that shadow routines');
SELECT
  finish ();
ROLLBACK;
