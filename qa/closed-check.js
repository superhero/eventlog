// The closed-connection check (RFC 0026) as a function that finds no closed consumer. A
// benchmark installs it under another name, or in place of the check, to measure the
// assignment without the check.
export function withoutClosedCheck(name = 'consumer_queues_release_closed')
{
  return `CREATE OR REPLACE FUNCTION ${name} (group_name TEXT)
  RETURNS NUMERIC[]
  LANGUAGE plpgsql
  AS $none$
BEGIN
  RETURN '{}';
END;
$none$;`;
}
