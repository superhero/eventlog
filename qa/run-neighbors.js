import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { otherRuns } from './latency-class.js';

const execute = promisify(execFile);
const LABEL = 'eventlog.qa.run';
const running = async () =>
{
  const { stdout } = await execute('docker', ['ps', '--filter', `label=${LABEL}`, '--format', `{{.Names}}\t{{.Label "${LABEL}"}}`], { timeout: 10000 });
  return stdout.split('\n').filter(Boolean).map(line =>
  {
    const [name, run] = line.split('\t');
    return { name, run };
  });
};

// The other QA containers of the host during a run (RFC 0061, T1): the running ones at the start
// and at the end, and each start between them, from one idle docker events process. stop gives the
// list, or null with the error when the harness could not see the full time.
export async function watchNeighbors(ownRun)
{
  const starts = [];
  let failure = null;
  const events = spawn('docker', ['events', '--filter', 'type=container', '--filter', 'event=start', '--filter', `label=${LABEL}`, '--format', `{{.Actor.Attributes.name}}\t{{index .Actor.Attributes "${LABEL}"}}`], { stdio: ['ignore', 'pipe', 'ignore'] });
  let stopping = false;
  let buffer = '';
  events.stdout.setEncoding('utf8');
  events.stdout.on('data', chunk =>
  {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines)
    {
      const [name, run] = line.split('\t');
      starts.push({ name, run });
    }
  });
  events.on('error', error =>
  {
    failure ??= `docker events failed: ${error.message}`;
  });
  events.on('exit', code =>
  {
    if (!stopping) failure ??= `docker events ended early (exit ${code})`;
  });
  // The process must subscribe before the first list, so no start falls between the two.
  await new Promise(done => setTimeout(done, 1000));
  const read = async () =>
  {
    try
    {
      starts.push(...await running());
    }
    catch (error)
    {
      failure ??= `docker ps failed: ${error.message}`;
    }
  };
  await read();
  const result = () => ({ neighbors: failure ? null : [...new Map(otherRuns(starts, ownRun).map(one => [`${one.name} ${one.run}`, one])).values()], error: failure });
  return {
    now: result,
    async stop()
    {
      if (stopping) return result();
      await read();
      stopping = true;
      events.kill();
      return result();
    },
  };
}
