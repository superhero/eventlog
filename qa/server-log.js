// The server log of a QA container. A crash of a server process shows only in this log: the
// client sees only "Connection terminated unexpectedly".

// The lines of a log that match a pattern, the last limit lines.
export function filterServerLog(text, pattern, limit = 200)
{
  return text.split('\n').filter(line => pattern.test(line)).slice(-limit).join('\n');
}

// The lines of the crash of a server process: the signal, the statement, and the errors.
export const crashLines = /terminated by signal|Failed process was running|^\t|PANIC|FATAL|ERROR|out of memory/;

// Reads the log of a container, and returns the lines that match the pattern.
export async function serverLog(container, pattern)
{
  const stream = await container.logs();
  const chunks = [];
  stream.on('data', chunk => chunks.push(chunk.toString()));
  await new Promise(done =>
  {
    stream.on('end', done);
    setTimeout(done, 2000);
  });
  stream.destroy?.();
  return filterServerLog(chunks.join(''), pattern);
}

// The lines before the first line that has the barrier and that match the pattern. Null when
// the text has no barrier line yet.
export function linesBefore(text, barrier, pattern)
{
  const lines = text.split('\n');
  const end = lines.findIndex(line => line.includes(barrier));
  if (end < 0) return null;
  return lines.slice(0, end).filter(line => pattern.test(line));
}

// Reads the log of a container until it has the barrier line, and returns the lines before it
// that match the pattern. A read stops when the barrier comes, when the stream ends, or after
// 2 s. A read with no barrier is done again: the log can show the barrier late. The limit of
// 30 s only stops a hang (SOP 0021, steps 4 and 5).
export async function serverLogBefore(container, barrier, pattern, limit = 30_000)
{
  const until = Date.now() + limit;
  for (;;)
  {
    const stream = await container.logs();
    const chunks = [];
    await new Promise(done =>
    {
      stream.on('data', chunk =>
      {
        chunks.push(chunk.toString());
        if (chunks.join('').includes(barrier)) done();
      });
      stream.on('end', done);
      setTimeout(done, 2000);
    });
    stream.destroy?.();
    const lines = linesBefore(chunks.join(''), barrier, pattern);
    if (lines) return lines;
    if (Date.now() > until) throw new Error(`the server log has no line "${barrier}" after ${limit} ms`);
    await new Promise(done => setTimeout(done, 500));
  }
}
