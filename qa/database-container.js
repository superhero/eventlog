import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Wait } from 'testcontainers';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cleanupProblems, containerProblems, hostLimits, isolation, postgresImage, startGate, withSiblings } from './environment.js';

const execute = promisify(execFile);

// The database container of a benchmark (RFC 0061): the memory limit with no swap, 4096 PIDs,
// the CPU quota, the CPU list and the slice of the limits, and no health check after the start.
// The start waits for pg_isready on localhost, so it ignores the server of the initialization,
// which has no TCP socket. QA_POSTGRES_IMAGE replaces the image (postgresImage).
export function databaseContainer(image, limits, { database, username, password })
{
  class DatabaseContainer extends PostgreSqlContainer
  {
    async beforeContainerCreated()
    {
      Object.assign(this.hostConfig, hostLimits(limits));
    }
  }
  return new DatabaseContainer(postgresImage(image))
    .withDatabase(database).withUsername(username).withPassword(password)
    .withHealthCheck({ test: ['NONE'] })
    .withWaitStrategy(Wait.forAll([Wait.forSuccessfulCommand(`PGPASSWORD=${password} pg_isready --host localhost --username ${username} --dbname ${database}`), Wait.forListeningPorts()]));
}

// The checks before the database starts (SOP 0019): the containers of an earlier run on the
// CPUs of this run, the start gate, and the isolation label. Each check uses the CPU list of
// the limits and the SMT siblings of its CPUs. Without a CPU list, the run is shared, and has
// no gate.
export async function preflight(limits)
{
  if (!limits.cpuset) return { isolation: isolation(null, []), gate: null, problems: [] };
  const cpus = withSiblings(limits.cpuset);
  const ids = (await execute('docker', ['ps', '--quiet', '--filter', 'label=eventlog.qa.run'], { timeout: 10000 })).stdout.split('\n').filter(Boolean);
  const inspects = ids.length ? JSON.parse((await execute('docker', ['inspect', ...ids], { timeout: 10000 })).stdout) : [];
  const problems = cleanupProblems(inspects, cpus, limits.cgroupParent);
  const gate = await startGate({ cpus });
  if (!gate.passed) problems.push(gate.reason);
  return { isolation: isolation(limits.cpuset, cpus), gate, problems };
}

// Reads the container with docker inspect, and throws when it differs from the limits.

export async function verifyDatabaseContainer(id, limits)
{
  const [inspect] = JSON.parse((await execute('docker', ['inspect', id], { timeout: 10000 })).stdout);
  const problems = containerProblems(inspect, limits);
  if (problems.length) throw new Error(`the database container differs from its limits: ${problems.join('; ')}`);
  return { memory_bytes: inspect.HostConfig.Memory, swap_bytes: 0, pids: inspect.HostConfig.PidsLimit, cpu: inspect.HostConfig.NanoCpus ? inspect.HostConfig.NanoCpus / 1e9 : null,
    cpuset: inspect.HostConfig.CpusetCpus || null, cgroup_parent: inspect.HostConfig.CgroupParent || null, health_check: 'none' };
}
