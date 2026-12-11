import assert from 'node:assert/strict';
import pg from 'pg';

// RFC 0036, M4: the keys "x-y" and "xy" give the same validator name. A session that cached
// the validator of one must not use it for the other, after a removal frees the name.
export async function validateValidatorCacheKey(client, connectionUri)
{
  console.log('Validator cache key: a freed validator name is not served from another session\'s cache');
  const register = (event, type) => client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-cache-key'::TEXT, 'event', $1::TEXT, 'schema', jsonb_build_object('type', $2::TEXT)));", [event, type]);
  const writer = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000 });
  try
  {
    await writer.connect();
    await register('x-y', 'integer');
    // The writer caches the validator of "x-y", and its event rolls back, so the contract can
    // still be removed.
    await writer.query('BEGIN');
    await writer.query("CALL log_insert ('qa-cache-key', '1', 'x-y', '1.0', '1'::JSONB);");
    await writer.query('ROLLBACK');
    await client.query("CALL log_insert ('system contract', NULL, 'contract removed', '1.0', '{\"aggregate\":\"qa-cache-key\",\"event\":\"x-y\",\"version\":\"1.0\"}'::JSONB);");
    await register('xy', 'string');
    await assert.doesNotReject(writer.query("CALL log_insert ('qa-cache-key', '1', 'xy', '1.0', '\"text\"'::JSONB);"), 'the new key is validated by its own schema');
    await assert.rejects(writer.query("CALL log_insert ('qa-cache-key', '1', 'xy', '1.0', '1'::JSONB);"), /invalid contract/u, 'the old schema no longer applies');
    console.log('Validator cache key passed: each session validates by the whole contract key');
  }
  finally
  {
    await writer.end();
  }
}
