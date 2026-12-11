import Ajv              from "ajv/dist/2020.js";
import standaloneCode   from "ajv/dist/standalone/index.js";
import equalModule      from "ajv/dist/runtime/equal.js";
import lengthModule     from "ajv/dist/runtime/ucs2length.js";

// Generated validators run in plv8 without Node's require function.
const equal     = equalModule.default  ?? equalModule;
const length    = lengthModule.default ?? lengthModule;
equal.code      = `(${equal.toString()})`;
length.code     = `(${length.toString()})`;

// Ajv logs through the console by default. The logger is off, so validation does not depend
// on the console of the runtime. Each registration gets a new
// instance: Ajv numbers the names in generated code per instance, so a shared instance
// would make the code depend on earlier registrations in the session, and a replay would
// create other code (ADR B02).
globalThis.ajvCompiler = () => new Ajv(
  {
    allErrors: true,
    addUsedSchema: false,
    logger: false,
    code: { source: true }
  });
globalThis.ajvStandaloneCode = standaloneCode;
