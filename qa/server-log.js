// The server log of a QA container. A crash of a server process shows only in this log: the
// client sees only "Connection terminated unexpectedly".

// The lines of a log that match a pattern, the last limit lines.
export function filterServerLog(text, pattern, limit = 200)
{
  return text.split('\n').filter(line => pattern.test(line)).slice(-limit).join('\n');
}

// The lines of the crash of a server process: the signal, the statement, and the errors.
// The CONTEXT and STATEMENT lines give the first frame of an error.
export const crashLines = /terminated by signal|Failed process was running|^\t|PANIC|FATAL|ERROR|CONTEXT|STATEMENT|out of memory/;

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
