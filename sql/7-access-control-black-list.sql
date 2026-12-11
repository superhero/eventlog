SET ROLE owner_log;

-- Each routine of the owner is private, unless a role is granted it (ADR C01). The
-- administrator revoked the routines of the extensions (sql/1-extensions.sql).
DO $$
DECLARE
  ROUTINE REGPROCEDURE;
BEGIN
  FOR ROUTINE IN
    SELECT
      p.oid::REGPROCEDURE
    FROM
      pg_catalog.pg_proc AS p
    WHERE
      p.pronamespace = pg_catalog.current_schema()::REGNAMESPACE
      AND p.proowner = CURRENT_USER::REGROLE
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', ROUTINE);
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION contract_next_version (TEXT, TEXT, TEXT) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION contract_allocated_versions (TEXT, TEXT) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION contract_validator_name (TEXT, TEXT, TEXT) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION major_minor_version_is_valid (TEXT) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION contract_allocate_version () FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION contract_root () FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION on_contract_registered () FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION on_derived_behavior () FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION derived_behavior_object_count (TEXT, TEXT) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION derived_behavior_routine_definitions (TEXT) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION on_contract_removed () FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION aggregate_partition_name (TEXT) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION contract_aggregate_partition_create () FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION project_aggregates () FROM PUBLIC;

-- Routines that run with the owner's rights resolve names through a fixed path, so a
-- caller's temporary tables cannot change what they read or write (ADR C02). The caller's
-- temporary schema is listed last, which keeps it from shadowing. Every such routine in
-- the schema is pinned here, including ones added later.
-- JIT is off: an estimate above jit_above_cost compiles a short statement on each call,
-- for about 5 ms, also when its plan reads one row (RFC 0042). The caller's session must
-- not turn it on either.
DO $$
DECLARE
  DEFINER REGPROCEDURE;
BEGIN
  FOR DEFINER IN
    SELECT
      p.oid::REGPROCEDURE
    FROM
      pg_catalog.pg_proc AS p
    WHERE
      p.pronamespace = pg_catalog.current_schema()::REGNAMESPACE
      AND p.prosecdef
  LOOP
    EXECUTE pg_catalog.format('ALTER ROUTINE %s SET search_path = %I, pg_temp', DEFINER, pg_catalog.current_schema());
    EXECUTE pg_catalog.format('ALTER ROUTINE %s SET jit = off', DEFINER);
  END LOOP;
END;
$$;
