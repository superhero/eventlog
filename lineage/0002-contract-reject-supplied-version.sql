-- event: procedure created
-- name: contract_reject_supplied_version
-- Only a replay supplies a contract version (ADR B02). Callers of the entry points never do.
CREATE PROCEDURE contract_reject_supplied_version (aggregate TEXT, event TEXT, event_body JSONB)
LANGUAGE plpgsql
AS $$
BEGIN
  IF aggregate = 'system contract' AND event = 'contract registered' AND pg_catalog.jsonb_typeof(event_body) = 'object' AND event_body ? 'version' THEN
    RAISE EXCEPTION 'contract version is allocated, not supplied'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'Remove version from the event body.';
  END IF;
END;
$$;
