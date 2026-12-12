import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Wait } from 'testcontainers';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { containerProblems, hostLimits } from './environment.js';

const execute = promisify(execFile);

// The database container of a benchmark (RFC 0061): the memory limit with no swap, 4096 PIDs,
// the CPU quota, the CPU list and the slice of the limits, and no health check after the start.
// The start waits for pg_isready on localhost, so it ignores the server of the initialization,
// which has no TCP socket.
export function databaseContainer(image, limits, { database, username, password })
{
  class DatabaseContainer extends PostgreSqlContainer
  {
    async beforeContainerCreated()
    {
      Object.assign(this.hostConfig, hostLimits(limits));
    }
  }
  return new DatabaseContainer(image)
    .withDatabase(database).withUsername(username).withPassword(password)
    .withHealthCheck({ test: ['NONE'] })
    .withWaitStrategy(Wait.forAll([Wait.forSuccessfulCommand(`PGPASSWORD=${password} pg_isready --host localhost --username ${username} --dbname ${database}`), Wait.forListeningPorts()]));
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
