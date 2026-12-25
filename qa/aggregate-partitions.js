// The partitions of the projection aggregates for a seed that writes the projection itself,
// with the triggers off (RFC 0055). Each partition is made as the kernel makes it
// (contract_aggregate_partition_create, sql/4-triggers.sql): the table is created, PUBLIC gets
// no rights (ADR C01), and the table is attached. The owner of aggregates owns the partition,
// as with the security-definer trigger. An aggregate that has its partition already keeps it,
// so a seed can start from a template that has some of the partitions. The seed connection
// must be a superuser, to give the partition to the owner.
export function aggregatePartitions(names)
{
  const list = names.map(name => `'${name.replaceAll("'", "''")}'`).join(', ');
  return `DO $seed$
DECLARE
  seeded TEXT;
  partition_name TEXT;
BEGIN
  FOREACH seeded IN ARRAY ARRAY[${list}]::TEXT[]
  LOOP
    partition_name := aggregate_partition_name (seeded);
    CONTINUE WHEN EXISTS (SELECT FROM pg_catalog.pg_class AS c WHERE c.relnamespace = 'aggregate_partitions'::REGNAMESPACE AND c.relname = partition_name);
    EXECUTE pg_catalog.format('CREATE TABLE aggregate_partitions.%I (aggregate TEXT NOT NULL, root TEXT NOT NULL, event_id NUMERIC NOT NULL)', partition_name);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE aggregate_partitions.%I FROM PUBLIC', partition_name);
    EXECUTE pg_catalog.format('ALTER TABLE aggregate_partitions.%I OWNER TO %I', partition_name, (SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class AS c WHERE c.oid = 'aggregates'::REGCLASS));
    EXECUTE pg_catalog.format('ALTER TABLE aggregates ATTACH PARTITION aggregate_partitions.%I FOR VALUES IN (%L)', partition_name, seeded);
  END LOOP;
END;
$seed$;`;
}

// Step 4 of RFC 0055: the build without the projection, in one run database. The idempotent
// append reads aggregates, so the caller checks first that no contract is idempotent.
export function withoutAggregates()
{
  return 'DROP TRIGGER project_aggregates ON log;';
}
