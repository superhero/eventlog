// Initialize these shims first: esbuild also injects their exports into the library's dependencies.
import { Buffer } from "buffer";
import process from "process/browser.js";
import avro from "avro-js/etc/browser/avro.js";

export { Buffer, process };

const identity = value => value;

function containsBinary(type, visited = new WeakSet())
{
  if (visited.has(type)) return false;
  visited.add(type);
  if (type instanceof avro.types.BytesType || type instanceof avro.types.FixedType) return true;
  if (type instanceof avro.types.RecordType) return type.getFields().some(field => containsBinary(field.getType(), visited));
  if (type instanceof avro.types.UnionType) return type.getTypes().some(branch => containsBinary(branch, visited));
  if (type instanceof avro.types.ArrayType) return containsBinary(type.getItemsType(), visited);
  if (type instanceof avro.types.MapType) return containsBinary(type.getValuesType(), visited);
  return false;
}

function prepareJSON(type, prepared = new WeakMap())
{
  if (prepared.has(type)) return prepared.get(type);

  // Named records can refer back to themselves, so recursive converters need a callable before their fields are built.
  let convert = identity;
  const forward = value => convert(value);
  prepared.set(type, forward);

  if (type instanceof avro.types.BytesType || type instanceof avro.types.FixedType)
  {
    // Avro JSON represents bytes as code points 0–255. Reject characters that a Buffer would silently truncate.
    convert = value =>
    {
      if (typeof value !== "string") return value;
      for (let index = 0; index < value.length; index++)
      {
        if (value.charCodeAt(index) > 255) return value;
      }
      return Buffer.from(value, "latin1");
    };
  }
  else if (type instanceof avro.types.RecordType)
  {
    const fields = type.getFields().map(field => [field.getName(), prepareJSON(field.getType(), prepared)]);
    convert = value =>
    {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      const copy = { ...value };
      for (const [name, prepare] of fields)
      {
        if (Object.prototype.hasOwnProperty.call(value, name)) copy[name] = prepare(value[name]);
      }
      return copy;
    };
  }
  else if (type instanceof avro.types.UnionType)
  {
    // Avro JSON keys a union value by its branch name: the name of a named type, otherwise the
    // type, such as "bytes". avro-js keys its branches the same way (RFC 0036, M5).
    const branches = new Map(type.getTypes().map(branch => [branch.getName() ?? branch.getName(true), prepareJSON(branch, prepared)]));
    convert = value =>
    {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      const keys = Object.keys(value);
      if (keys.length !== 1 || !branches.has(keys[0])) return value;
      const name = keys[0];
      return { [name]: branches.get(name)(value[name]) };
    };
  }
  else if (type instanceof avro.types.ArrayType)
  {
    const prepare = prepareJSON(type.getItemsType(), prepared);
    convert = value => Array.isArray(value) ? value.map(prepare) : value;
  }
  else if (type instanceof avro.types.MapType)
  {
    const prepare = prepareJSON(type.getValuesType(), prepared);
    convert = value => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, prepare(item)])) : value;
  }
  return forward;
}

globalThis.avro = {
  ...avro,
  compileSchema(schema)
  {
    // The parser treats "null" as a JSON literal unless primitive schema strings are JSON-quoted.
    const type = avro.parse(JSON.stringify(schema));
    // Ordinary JSON-compatible Avro types need no copying or representation conversion.
    const prepare = containsBinary(type) ? prepareJSON(type) : identity;
    return payload =>
    {
      const value = prepare(payload);
      // Successful writes do not need the path tracking used to produce diagnostics.
      if (type.isValid(value)) return null;
      const errors = [];
      type.isValid(value, {
        errorHook(path, value, invalidType)
        {
          errors.push({
            instancePath: path.length ? "/" + path.map(part => String(part).replace(/~/g, "~0").replace(/\//g, "~1")).join("/") : "",
            message: `must match Avro ${invalidType.getName(true)}`
          });
        }
      });
      return errors;
    };
  }
};
