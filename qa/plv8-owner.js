// A QA-only fixture for the validator caches (json- and avro-schema-validation-cache.feature).
// Validation runs in the plv8 context of the owner, so the fixture is a function of the owner
// that runs a JavaScript expression in that context, in the backend of the caller. Only the
// disposable QA database has it.
export async function createOwnerFixture(client, grantee = 'qa_write_api')
{
  // Its own schema, so the replay probe, which compares public, does not see it.
  await client.query("CREATE SCHEMA IF NOT EXISTS qa_fixture;");
  await client.query(`GRANT USAGE ON SCHEMA qa_fixture TO ${grantee};`);
  await client.query("CREATE OR REPLACE FUNCTION qa_fixture.qa_plv8_owner (expression TEXT)\n  RETURNS JSONB\n  LANGUAGE plv8\n  SECURITY DEFINER AS $owner$\nreturn eval(expression);\n$owner$;");
  await client.query("ALTER FUNCTION qa_fixture.qa_plv8_owner (TEXT) OWNER TO owner_log;");
  await client.query("REVOKE ALL ON FUNCTION qa_fixture.qa_plv8_owner (TEXT) FROM PUBLIC;");
  await client.query(`GRANT EXECUTE ON FUNCTION qa_fixture.qa_plv8_owner (TEXT) TO ${grantee};`);
}

// Counts, in the backend of the connection: function resolutions, SQL statements, Ajv
// compilations, Avro runtime loads and Avro compilations. The counters wrap the runtime, and do
// not change what it returns.
const instrument = `(() => {
  if (globalThis.qa) return true;
  const qa = globalThis.qa = { find: 0, found: [], sql: [], ajv: 0, load: 0, compile: 0 };
  const find = plv8.find_function;
  plv8.find_function = function (...args) { qa.find++; qa.found.push(String(args[0])); return find.apply(this, args); };
  const execute = plv8.execute;
  plv8.execute = function (...args) { qa.sql.push(String(args[0])); return execute.apply(this, args); };
  let compiler = globalThis.ajvCompiler;
  Object.defineProperty(globalThis, 'ajvCompiler', {
    configurable: true,
    get: () => compiler && ((...args) => { qa.ajv++; return compiler(...args); }),
    set: value => { compiler = value; }
  });
  let runtime = globalThis.avro;
  Object.defineProperty(globalThis, 'avro', {
    configurable: true,
    get: () => runtime,
    set: value => {
      qa.load++;
      const compileSchema = value.compileSchema;
      runtime = { ...value, compileSchema(...args) { qa.compile++; return compileSchema.apply(this, args); } };
    }
  });
  return plv8.find_function !== find && plv8.execute !== execute;
})()`;

const reset = '(() => { Object.assign(globalThis.qa, { find: 0, found: [], sql: [], ajv: 0, load: 0, compile: 0 }); return true; })()';

// The cache keys of the application: the first append of a connection also validates its
// "connection registered" event, a system key.
const read = `(() => {
  const cached = globalThis.cachedSchemaValidators;
  const prepared = globalThis.preparedAvroValidators;
  const keys = (map, filter = () => true) => map ? [...map.keys()].filter(key => !key.startsWith('system ') && filter(key)).map(key => key.split('\\u001f').join('/')) : [];
  return {
    ...globalThis.qa,
    map: Boolean(cached),
    runtime: Boolean(globalThis.avro),
    cached: keys(cached),
    prepared: keys(prepared),
    shared: cached ? keys(prepared, key => cached.get(key) === prepared.get(key)) : []
  };
})()`;

// The helpers of one writer connection.
export function ownerContext(writer)
{
  const run = async expression => (await writer.query('SELECT\n  qa_fixture.qa_plv8_owner ($1) AS value;', [expression])).rows[0].value;
  return {
    instrument: async () =>
    {
      if (!(await run(instrument))) throw new Error('qa_plv8_owner: plv8.find_function and plv8.execute cannot be wrapped');
    },
    reset: () => run(reset),
    read: () => run(read),
    run
  };
}
