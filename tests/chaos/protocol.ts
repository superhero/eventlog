// The settings and the messages between the chaos test and its stand-in processes (RFC 0057,
// question 8). Node.js runs the stand-ins from their TypeScript source, so this file uses
// only syntax that Node.js can remove: types, and no enums.

// How a stand-in consumer confirms its work:
// - early: it confirms at once;
// - late: it waits a short random time, then confirms;
// - serial: it confirms at once, and does one item at a time;
// - ahead: it confirms each item at once, and does one task at a time, so it can hold confirmed
//   work that did not start.
export type ConfirmProfile = 'early' | 'late' | 'serial' | 'ahead';

export interface ConsumerSettings
{
  // The consumer login, and a reader login for completeNotification.
  uri: string;
  readerUri: string;
  group: string;
  profile: ConfirmProfile;
  // A consumer that holds its work never finalizes it: it stops before the confirmation, or
  // after it. The test of the connection watcher uses it.
  hold?: 'unconfirmed' | 'confirmed';
  seed: number;
  // The time of the confirmation delay (late) and of the task, from and to, in milliseconds.
  confirmMilliseconds: [number, number];
  taskMilliseconds: [number, number];
  // A consumer that another connection unregisters stops at once. With "stay", it tells the
  // test and stays, so that its confirmed work stays in flight.
  whenUnregistered?: 'stay';
}

export interface ProducerItem
{
  root: string;
  // Each consumer that takes a poison item stops at once: when it takes the item, before the
  // confirmation, or in the task, after the confirmation.
  poison?: 'taken' | 'task';
  // Published as due now, with a deadline in one hour.
  deadline?: boolean;
  // The task of attempt 1 waits for a message of the test ("release"), or for the stop signal
  // of its connection. A later attempt is a normal task.
  gate?: true;
}

export interface ProducerSettings
{
  uri: string;
  aggregate: string;
  event: string;
  items: ProducerItem[];
  intervalMilliseconds: number;
}

// The messages of a consumer. The index is the place of the item in the input of the producer,
// from the event body. The test records each message when it arrives. A consumer sends
// "task" before the side effect starts, and waits until the message is sent, so the record of
// a side effect is never lost (RFC 0057, option E1). One process can be several consumers: after
// a lost connection, it connects again as a new consumer, and sends "registered" with the new
// consumer ID. Each message of the work names the consumer of its connection.
export type ConsumerMessage =
  | { type: 'registered'; consumerId: string }
  | { type: 'taken'; consumerId: string; eventId: string; group: string; attempt: number; index: number }
  | { type: 'confirmed'; consumerId: string; eventId: string; group: string; attempt: number }
  | { type: 'task'; consumerId: string; eventId: string; group: string; attempt: number; index: number }
  | { type: 'finalized'; consumerId: string; eventId: string; group: string }
  | { type: 'failed'; message: string }
  // The helper gave a notification to the handler. A serial consumer sends it before the item
  // waits for its turn, so the test knows that the item is in the process.
  | { type: 'notified'; consumerId: string; eventId: string }
  // The database refused a confirmation, for example of an item that a stop gave back
  // (SQLSTATE 55000). The consumer starts no task for it (SOP 0010, step 9).
  | { type: 'refused'; consumerId: string; eventId: string; group: string; attempt: number; code: string }
  // stop() of the helper ended. The process then ends with code 0.
  | { type: 'stopped' }
  | { type: 'pong'; id: number }
  // Another connection unregistered the consumer, and it stays (whenUnregistered).
  | { type: 'unregistered'; consumerId: string }
  // A failed connection attempt or a lost connection, while the test expects a restart of the
  // server.
  | { type: 'attempt failed'; message: string };

// The messages of the test to a consumer: stop the consumer, give its stop a time limit, open the gate of the gated tasks,
// answer with "pong", and expect the connection errors of a restart of the server.
export type TestMessage =
  | { type: 'stop' }
  | { type: 'limit stop'; timeoutMilliseconds: number }
  | { type: 'release' }
  | { type: 'ping'; id: number }
  | { type: 'expect restart' };

export type ProducerMessage =
  | { type: 'published'; index: number; root: string; eventId: string }
  | { type: 'done' };

// The exit codes of a stand-in. A poison item ends the consumer with SIGKILL, as a crash.
export const exitFailed = 4;
export const exitUnregistered = 5;

// The time limit of a run: the wait until the work is done (settle), and the time of the
// producers. Due work waits for the pacer, whose first run after a start of the database
// waits for the next minute (SOP 0010, step 6), so the settle limit is two minutes, and more
// for a large run. The producer sends each item each 50 ms, and two times after a crash.
export const settleMilliseconds = (count: number): number => 120_000 + count * 500;
export const produceMilliseconds = (count: number): number => count * 200;

// The default size of the last scenario (CHAOS_EVENTS). vitest.config.ts calculates the time
// limits from it, and the feature shows it.
export const defaultEvents = 60;

// A whole number from an environment variable, or the fallback when the variable is not set or
// is not a number. Thus 0 is a value.
export function size(name: string, fallback: number): number
{
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isNaN(value) ? fallback : value;
}

// A small seeded generator (mulberry32), so a run can be repeated with the same seed.
export function random(seed: number): () => number
{
  let state = seed >>> 0;
  return () =>
  {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// A whole number from low to high, both included.
export function between(next: () => number, [low, high]: [number, number]): number
{
  return low + Math.floor(next() * (high - low + 1));
}

// Sends a message to the test, and waits until it is sent.
export function send(message: ConsumerMessage | ProducerMessage): Promise<void>
{
  return new Promise((done, fail) =>
  {
    if (!process.send) return fail(new Error('a stand-in must run as a child process with an IPC channel'));
    process.send(message, undefined, undefined, error => error ? fail(error) : done());
  });
}

export const delay = (milliseconds: number): Promise<void> => new Promise(done => setTimeout(done, milliseconds));
