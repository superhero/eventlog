import { build } from "esbuild";
import { readFile, readdir, rm, cp, copyFile, writeFile, chmod } from "node:fs/promises";
import { renderBuildSettings } from "./src/config/render.js";
import { eventKinds, eventName, loadSettings, settingBody, settingContract, settingKeys, settingObjects } from "./src/config/settings.js";

const outfile = "build/ajv.sql";
const unicodePropertyEscape = /\\[pP]\{/;

// plv8's V8 is built without Unicode property escapes, and fast-uri uses one.
// [^\x00-\x7F] matches the same characters as \P{ASCII}.
const asciiPropertyEscape = {
  name: "ascii-property-escape",
  setup(build)
  {
    build.onLoad({ filter: /fast-uri[\\/]index\.js$/ }, async ({ path }) =>
    {
      const source = await readFile(path, "utf8");
      return { contents: source.replaceAll("/\\P{ASCII}/u", "/[^\\x00-\\x7F]/"), loader: "js" };
    });
  },
};

await build({
  entryPoints: ["src/plv8/ajv.js"],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  banner: { js: "SET ROLE owner_log;\nCREATE OR REPLACE PROCEDURE contract_load_ajv() LANGUAGE plv8 AS $ajv$" },
  footer: { js: "$ajv$;" },
  outfile,
  plugins: [asciiPropertyEscape],
});

if (unicodePropertyEscape.test(await readFile(outfile, "utf8")))
{
  throw new Error(`${outfile} still contains a Unicode property escape, which plv8 cannot parse`);
}

await build({
  entryPoints: ["src/plv8/avro.js"],
  inject: ["src/plv8/avro.js"],
  // avro-js exports its types using constructor names.
  keepNames: true,
  bundle: true,
  minify: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  banner: { js: "SET ROLE owner_log;\nCREATE OR REPLACE PROCEDURE contract_load_avro() LANGUAGE plv8 AS $avro$" },
  footer: { js: "$avro$;" },
  outfile: "build/avro.sql",
});

await rm("build/init", { recursive: true, force: true });
await cp("sql", "build/init", { recursive: true });
await copyFile(outfile, "build/init/2-ajv.sql");
await copyFile("build/avro.sql", "build/init/2-avro.sql");

// The settings (RFC 0058). The build takes the values of its environment: EVENTLOG_ENV names
// it (local by default), and config.<env>.* and the EVENTLOG_ variables change the defaults.
// The PROCESS keys stay out, so the build reads no secret of a client. Only pg.database is
// needed, because pg_cron runs its jobs only in the database that it names.
const { values: settings } = loadSettings({ select: ({ key, spec }) => !spec["x-secret"] && (spec["x-kind"] !== "PROCESS" || key === "pg.database") });

// Each lineage file becomes one derived behavior event, in file name order (ADR B04,
// RFC 0020). The header lines give the event, the object name and the grants. The render step
// first writes each build setting into the source (RFC 0058, R1), so the event holds the value.
const header = /^-- (event|name|granted_to): (.+)\n/;
const events = [];
for (const file of (await readdir("lineage")).filter(name => name.endsWith(".sql")).sort())
{
  let source = renderBuildSettings(await readFile(`lineage/${file}`, "utf8"), settings, `lineage/${file}`);
  const fields = {};
  for (let match; (match = source.match(header)); source = source.slice(match[0].length))
  {
    fields[match[1]] = match[2].trim();
  }
  if (!/^[a-z]+ [a-z]+$/.test(fields.event ?? "") || !fields.name)
  {
    throw new Error(`lineage/${file} must start with an "-- event:" line and a "-- name:" line`);
  }
  const body = { name: fields.name, definition: source.trim() };
  if (fields.granted_to) body.granted_to = fields.granted_to.split(",").map(role => role.trim());
  // A plain insert by the owner: the append entry point is itself a lineage event, and the
  // setup has no other writer, so it needs no append lock (RFC 0037).
  // The root of a structure event is the name of its object (RFC 0044).
  events.push(`INSERT INTO log (aggregate, root, event, version, event_body)\n  VALUES ('system derived behavior', '${fields.name.replaceAll("'", "''")}', '${fields.event}', '1.0', '${JSON.stringify(body).replaceAll("'", "''")}'::JSONB);`);
}

// The image build reads these resolved values, not the config files: thus the variables apply
// to the image too, and no secret of a config file enters the build context (RFC 0058). It is
// also the record of the build settings, in the layout of a config file.
const resolved = Object.fromEntries(settingObjects.map(object => [object, {}]));
for (const { key, object, section, name } of settingKeys())
{
  if (Object.hasOwn(settings, key)) (resolved[object][section] ??= {})[name] = settings[key];
}
await writeFile("build/config.build.json", `${JSON.stringify(resolved, null, 2)}\n`);
const quoted = text => `'${String(text).replaceAll("'", "''")}'`;
const keysOf = selected => settingKeys().filter(({ spec }) => selected.includes(spec["x-kind"]));

// Each setting that the database holds gets one contract, then its first value, after the
// lineage that creates their projection. One contract for each key, so a new key changes no
// other contract (RFC 0058, question 6). The contract registration allocates the version.
for (const { key, spec } of keysOf(eventKinds))
{
  const contract = { aggregate: "system setting", event: eventName(key), schema: settingContract(key, spec) };
  events.push(`INSERT INTO log (aggregate, root, event, version, event_body)\n  VALUES ('system contract', ${quoted(`system setting.${eventName(key)}.1.0`)}, 'contract registered', '1.0', ${quoted(JSON.stringify(contract))}::JSONB);`);
}
for (const { key, spec } of keysOf(eventKinds))
{
  events.push(`INSERT INTO log (aggregate, root, event, version, event_body)\n  VALUES ('system setting', ${quoted(key)}, ${quoted(eventName(key))}, '1.0', ${quoted(JSON.stringify(settingBody(key, spec, settings[key])))}::JSONB);`);
}

// The settings of the kind DATABASE are defaults of the event database, which the setup
// administrator sets. A client on a failed host sends no close, so its server process stays,
// and its consumers stay online with their unconfirmed work. Keepalives end the process when
// the connection is idle, and tcp_user_timeout when sent data waits (RFC 0028). The schema
// gives each value as an integer, so no text enters the SQL.
const databaseSettings = keysOf(["DATABASE"]).map(({ key, spec }) => `  EXECUTE pg_catalog.format('ALTER DATABASE %I SET ${spec["x-parameter"]} = ${Number(settings[key])}', pg_catalog.current_database());`);
await writeFile("build/init/1-settings.sql", `-- Made by build.js from the settings of the kind DATABASE (RFC 0058). Do not edit.\nDO $$\nBEGIN\n${databaseSettings.join("\n")}\nEND;\n$$;\n`);

// The server parameters, which the image adds to postgresql.conf.sample (Dockerfile). Every new
// cluster preloads pg_stat_statements and records statements inside procedures and triggers (ADR
// A06). It preloads pg_cron, which runs jobs in the event database, with background workers (ADR
// A12). The settings of the kind SERVER follow. On RDS the parameter group sets the same values.
const serverSettings = [
  "shared_preload_libraries = 'pg_stat_statements,pg_cron'",
  "pg_stat_statements.track = all",
  `cron.database_name = ${quoted(settings["pg.database"])}`,
  "cron.use_background_workers = on",
  ...keysOf(["SERVER"]).map(({ key, spec }) => `${spec["x-parameter"]} = ${Number.isInteger(settings[key]) ? settings[key] : quoted(settings[key])}`),
];
await writeFile("build/postgresql.conf", `${serverSettings.join("\n")}\n`);

// The owner appends the lineage, so each structure event runs with its rights (RFC 0049).
await writeFile("build/init/9-lineage.sql", `BEGIN;\nSET LOCAL ROLE owner_log;\n${events.join("\n")}\nCOMMIT;\n`);

// The server in the container reads the init files as another user. A umask such as 077 makes
// the new files readable only by their owner, so make up fails. The files hold no secret.
for (const file of await readdir("build/init")) await chmod(`build/init/${file}`, 0o644);
