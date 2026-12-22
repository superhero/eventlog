// The DEBUG messages of a failed try of the pacer, and the checks of the probes (issue #23).
// A pure module, so a test can give it synthetic messages (SOP 0021, steps 2 and 7). Each time
// is from the server clock, in microseconds since the epoch.

const stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;

// Microseconds since the epoch, or null when the text is not a full UTC time with
// microseconds. Date.parse keeps only the milliseconds, so the microseconds come from the text.
export function micros(text)
{
  if (typeof text !== 'string' || !stamp.test(text)) return null;
  const millis = Date.parse(`${text.slice(0, 19)}Z`);
  if (Number.isNaN(millis)) return null;
  return millis * 1000 + Number(text.slice(20, 26));
}

// One try from a DEBUG message of the pacer for the item, for example
// 'step of group qa-pacer-backoff'. Null when the message is about another item. A field that
// is missing or not valid is null, so the check names the try.
export function pacerTry(message, item)
{
  const prefix = `the pacer ${item} `;
  if (!message.startsWith(prefix)) return null;
  const rest = message.slice(prefix.length);
  const field = pattern => pattern.exec(rest)?.[1] ?? null;
  const number = field(/\btry (\d+):/u);
  return {
    message,
    number: number === null ? null : Number(number),
    started: micros(field(/^started at (\S+) and/u)),
    failed: micros(field(/\bfailed at (\S+),/u)),
    until: micros(field(/the next try is not before (\S+)$/u)),
  };
}

// Checks the tries against the planned pauses, in seconds. From try 2, no try starts before
// the end of the pause before it. With lateBelow, in seconds, each try also fails less than
// that time after the end of the pause before it. Returns the delays of tries 2 to n, in
// microseconds after the end of the pause before each try: start is the start delay, and
// failure is the failure delay.
export function checkPacerTries(tries, planned, { lateBelow } = {})
{
  tries.forEach((one, index) =>
  {
    for (const [key, name] of [['number', 'number'], ['started', 'start time'], ['failed', 'failure time'], ['until', 'next time']])
      if (one[key] === null || one[key] === undefined) throw new Error(`try ${index + 1} has no valid ${name}: ${one.message}`);
  });
  const numbers = tries.map(({ number }) => number);
  const expected = planned.map((pause, index) => index + 1);
  if (JSON.stringify(numbers) !== JSON.stringify(expected)) throw new Error(`the tries are ${JSON.stringify(numbers)}, not ${JSON.stringify(expected)}`);
  tries.forEach(({ started, failed, number }) =>
  {
    if (started > failed) throw new Error(`try ${number} starts after its failure`);
  });
  tries.forEach(({ failed, until, number }, index) =>
  {
    if (until - failed !== Math.round(planned[index] * 1e6)) throw new Error(`pause ${number} is ${(until - failed) / 1e6} s, not ${planned[index]} s`);
  });
  const start = [];
  const failure = [];
  tries.slice(1).forEach(({ started, failed, number }, index) =>
  {
    const end = tries[index].until;
    if (started < end) throw new Error(`try ${number} starts ${(end - started) / 1e6} s before the pause of try ${number - 1} ends`);
    if (lateBelow !== undefined && failed - end >= Math.round(lateBelow * 1e6)) throw new Error(`try ${number} fails ${(failed - end) / 1e6} s after the pause of try ${number - 1} ends, not less than ${lateBelow} s`);
    start.push(started - end);
    failure.push(failed - end);
  });
  return { start, failure };
}
