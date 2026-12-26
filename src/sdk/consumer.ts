import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from 'pg';
import { listen } from './notifications.js';
import type { EventNotification, UnregisteredNotification } from './notifications.js';
import { connectionsIdentify, consumersRegisterWithRetry, consumersUnregisterWithRetry } from './routines.js';
import { query } from './serial.js';

// A consumer that connects again after a lost connection (RFC 0057, option G). After a loss it
// waits, then connects again as a new consumer: a new connection is a new consumer (ADR B05).
// Each call of the handler gets the client, the consumer ID and the stop signal of its own
// connection. The helper does not complete, confirm or finalize: the handler does, so the
// application keeps its own confirmation policy (SOP 0010, step 8).

// The client options of a consumer connection. The keepalives are the values of SOP 0010,
// step 1. node-postgres cannot set the interval or the count of the probes, so Node.js finds a
// silent loss on an idle connection after about 40 s (30 s, then 10 probes of 1 s). Each
// connection attempt has a time limit of 10 s, the cap of the wait.
export const consumerClientDefaults = { keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 10_000 } as const;

export interface ConsumerContext
{
  // The client of this connection, for the SDK calls of the handler.
  client: Client;
  // The connection ID of this connection.
  consumerId: string;
  // Aborts when this connection is lost. The reason is a ConsumerConnectionLostError. A stop
  // does not abort it, because the work in flight finishes. Only the time limit of a stop
  // aborts it, with a ConsumerStopTimeoutError.
  signal: AbortSignal;
}

export interface ReconnectOptions
{
  // The highest wait after the first failure. Default 200 ms. Each failure doubles it.
  baseMilliseconds?: number;
  // The highest wait. Default 10000 ms.
  capMilliseconds?: number;
  // A value from 0 to 1 for the jitter. Default Math.random. A test gives a fixed value.
  random?: () => number;
  // Waits the time, and rejects when the signal aborts. Default: setTimeout of
  // node:timers/promises. A test gives its own clock (SOP 0021, step 2).
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

export interface ConsumerOptions
{
  // Makes a new client that is not connected, for each connection. Spread
  // consumerClientDefaults into its options.
  createClient: () => Client;
  // One or more groups. The helper registers the consumer in this order.
  groups: readonly string[];
  handler: (notification: EventNotification, context: ConsumerContext) => void | Promise<void>;
  // Gets each error: a lost connection, a failed connection attempt, an error of a handler or
  // of a callback.
  onError: (error: unknown) => void;
  // Called after each registration, also the first. An error goes to onError, and the
  // connection stays.
  onOnline?: (context: ConsumerContext) => void;
  // Another connection unregistered the consumer. Without it, onError gets a
  // ConsumerUnregisteredError. The helper does not register again.
  onUnregistered?: (notification: UnregisteredNotification, context: ConsumerContext) => void | Promise<void>;
  reconnect?: ReconnectOptions;
  // The number of events after which the helper replaces the connection. It bounds the memory of
  // the server process, which increases by about 280 bytes for each event (RFC 0072). The helper
  // stops the consumer as stop() does, then connects at once as a new consumer with a new ID. It
  // gets no work until the handlers of the old connection end, so a handler needs a time limit.
  // A whole number from 1. Default: no replacement.
  renewAfterEvents?: number;
}

export interface StopOptions
{
  // The time limit of the stop, from this call. Above 0, at most 2147483647 ms (the limit of
  // setTimeout). Without it, the stop waits for the handlers with no limit.
  timeoutMilliseconds?: number;
}

export interface Consumer
{
  // Unregisters the consumer from its groups, waits for the handlers of its connection, and
  // closes the connection. During a wait, it stops the wait. No connection follows. A second
  // call returns the same promise, and can give a time limit to a stop that has none. The
  // first limit that ends applies.
  // After the limit, it aborts the stop signal with a ConsumerStopTimeoutError and closes the
  // connection, also during a statement. The promise then resolves, and onError gets the
  // error. The recovery mode applies to the confirmed work. A handler that ignores its signal
  // can still run in the process, so the application must then exit.
  // A limit that is not valid rejects with a RangeError, and stops nothing.
  stop(options?: StopOptions): Promise<void>;
}

// The reason of the stop signal, and the error that onError gets for a lost connection.
export class ConsumerConnectionLostError extends Error
{
  constructor(readonly consumerId: string | null, cause: unknown)
  {
    super(`the connection of consumer ${consumerId ?? '(not identified)'} was lost: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'ConsumerConnectionLostError';
  }
}

// The reason of the stop signal, and the error that onError gets, when a stop reached its time
// limit.
export class ConsumerStopTimeoutError extends Error
{
  constructor(readonly consumerId: string | null, readonly timeoutMilliseconds: number)
  {
    super(`the stop of consumer ${consumerId ?? '(not identified)'} reached its time limit of ${timeoutMilliseconds} ms`);
    this.name = 'ConsumerStopTimeoutError';
  }
}

// The highest delay of setTimeout. It runs a longer delay at once.
const maxTimeoutMilliseconds = 2_147_483_647;

// The wait before a connection attempt, after the given number of failures. The ceiling is the
// base, doubled after each failure, at most the cap. The wait is from half the ceiling to the
// ceiling, so it is never zero, and consumers that lost the same server do not connect at the
// same time.
export function reconnectDelay(failures: number, options: Pick<ReconnectOptions, 'baseMilliseconds' | 'capMilliseconds'> = {}, random: () => number = Math.random): number
{
  const base = options.baseMilliseconds ?? 200;
  const cap = options.capMilliseconds ?? 10_000;
  const ceiling = Math.min(cap, base * 2 ** Math.max(0, failures - 1));
  return Math.round(ceiling / 2 + random() * ceiling / 2);
}

// An error that a lost connection can give: the server ended the process (SQLSTATE class 57P)
// or the session (severity FATAL or PANIC). The severity can be a translation, so the code is
// also tested. The error can also come from another connection, for example a pool, so the
// helper tests its own connection before it calls it a loss.
function isFatal(error: unknown): boolean
{
  if (error === null || typeof error !== 'object') return false;
  const { severity, code } = error as { severity?: unknown; code?: unknown };
  return severity === 'FATAL' || severity === 'PANIC' || (typeof code === 'string' && code.startsWith('57P'));
}

const ignore = (): void => undefined;

// One connection of the consumer, from its start to its end.
class Connection
{
  readonly controller = new AbortController();
  readonly handlers = new Set<Promise<void>>();
  readonly lost: Promise<ConsumerConnectionLostError>;
  // Resolves when the stop reached its time limit.
  readonly expired: Promise<void>;
  // The error of that limit.
  timeout?: ConsumerStopTimeoutError;
  readonly registered: string[] = [];
  consumerId: string | null = null;
  unlisten?: () => Promise<void>;
  // Set just before the helper ends the client, so that the end is not a loss.
  closing = false;
  private markLost!: (reason: ConsumerConnectionLostError) => void;
  private markExpired!: () => void;
  // Resolves when the connection got the number of events of renewAfterEvents.
  readonly full: Promise<void>;
  private markFull!: () => void;
  private events = 0;

  constructor(readonly client: Client, private readonly limit: number)
  {
    this.lost = new Promise(resolve => void (this.markLost = resolve));
    this.expired = new Promise(resolve => void (this.markExpired = resolve));
    this.full = new Promise(resolve => void (this.markFull = resolve));
    // node-postgres can emit "error" two times and then "end" for one loss. The "error"
    // listener stays, so that no later error stops the process.
    client.on('error', error => this.lose(error));
    client.on('end', () => this.lose(new Error('the connection ended')));
  }

  get signal(): AbortSignal
  {
    return this.controller.signal;
  }

  // Counts one event of the connection.
  count(): void
  {
    this.events += 1;
    if (this.events >= this.limit) this.markFull();
  }

  // The loss starts at the first sign. The signal aborts at once, in the same call.
  lose(cause: unknown): void
  {
    if (this.closing || this.signal.aborted) return;
    const reason = new ConsumerConnectionLostError(this.consumerId, cause);
    this.controller.abort(reason);
    this.markLost(reason);
  }

  // The stop reached its time limit. client.end() can wait for a server that does not answer, so
  // this closes the socket. Each statement that waits on the client then fails, so no step of
  // the stop waits for one.
  expire(timeoutMilliseconds: number): void
  {
    this.closing = true;
    this.timeout = new ConsumerStopTimeoutError(this.consumerId, timeoutMilliseconds);
    this.controller.abort(this.timeout);
    this.client.connection.stream.destroy();
    this.markExpired();
  }

  // Tests the connection with a statement in the chain of the client (serial.ts). A fatal error
  // of another connection does not end this one.
  async alive(): Promise<boolean>
  {
    return query(this.client, 'SELECT 1').then(() => true, () => false);
  }

  async end(): Promise<void>
  {
    this.closing = true;
    await this.client.end().catch(ignore);
  }
}

export async function startConsumer(options: ConsumerOptions): Promise<Consumer>
{
  const base = options.reconnect?.baseMilliseconds ?? 200;
  const cap = options.reconnect?.capMilliseconds ?? 10_000;
  if (!options.groups.length) throw new RangeError('a consumer needs one or more groups');
  if (!(base > 0)) throw new RangeError(`the base wait must be above 0 ms: ${base}`);
  if (!(cap >= base)) throw new RangeError(`the cap of the wait must be the base wait or more: ${cap} < ${base}`);
  const limit = options.renewAfterEvents ?? Infinity;
  if (limit !== Infinity && !(Number.isSafeInteger(limit) && limit > 0)) throw new RangeError(`the events of a connection must be a whole number from 1: ${limit}`);
  const random = options.reconnect?.random ?? Math.random;
  const wait = options.reconnect?.wait ?? ((milliseconds: number, signal: AbortSignal) => sleep(milliseconds, undefined, { signal }));
  const stopping = new AbortController();
  const stopRequested = new Promise<null>(resolve => stopping.signal.addEventListener('abort', () => resolve(null), { once: true }));

  // Each callback of the application runs here: an error of onError is ignored, and an error of
  // another callback goes to onError.
  const report = (error: unknown): void =>
  {
    try
    {
      options.onError(error);
    }
    catch
    {
      // onError has no place to report its own error.
    }
  };
  const call = (callback: () => void): void =>
  {
    try
    {
      callback();
    }
    catch (error)
    {
      report(error);
    }
  };

  // An error of a handler, of onUnregistered or of a statement of the helper on a connection.
  // After a loss, the error is a result of the loss. A fatal error is a loss only when the
  // connection does not answer.
  const fail = async (connection: Connection, error: unknown): Promise<void> =>
  {
    if (connection.signal.aborted) return;
    if (isFatal(error) && !await connection.alive())
    {
      connection.lose(error);
      return;
    }
    if (!connection.signal.aborted) report(error);
  };

  // The last connection that the helper made. The time limit of a stop ends it, also while it
  // starts.
  let newest: Connection | undefined;

  // Connects, identifies, listens and registers. A failure unregisters the groups that it
  // registered, ends the client and rejects.
  const open = async (): Promise<Connection> =>
  {
    const connection = new Connection(options.createClient(), limit);
    newest = connection;
    const { client } = connection;
    try
    {
      await client.connect();
      const { connectionId: consumerId, channel } = await connectionsIdentify(client);
      connection.consumerId = consumerId;
      const context: ConsumerContext = { client, consumerId, signal: connection.signal };
      const run = (notification: EventNotification): void =>
      {
        const handled: Promise<void> = Promise.resolve()
          .then(() => options.handler(notification, context))
          .catch((error: unknown) => fail(connection, error))
          .finally(() => void connection.handlers.delete(handled));
        connection.handlers.add(handled);
        connection.count();
      };
      const onUnregistered = options.onUnregistered;
      connection.unlisten = await listen(client, channel, run, error => void fail(connection, error), onUnregistered ? notification => onUnregistered(notification, context) : undefined);
      for (const group of options.groups)
      {
        await consumersRegisterWithRetry(client, group);
        connection.registered.push(group);
      }
      const onOnline = options.onOnline;
      if (onOnline) call(() => onOnline(context));
      return connection;
    }
    catch (error)
    {
      // A registration can assign work before the next group fails. The unregistration gives
      // the unconfirmed work back at once.
      connection.lose(error);
      for (const group of connection.registered) await consumersUnregisterWithRetry(client, group).catch(ignore);
      await connection.end();
      throw error;
    }
  };

  // The stop of a connection that is online. A loss during the stop aborts its signal, and
  // onError gets it one time. The same applies to the time limit of the stop.
  const close = async (connection: Connection): Promise<void> =>
  {
    await connection.unlisten?.().catch((error: unknown) => fail(connection, error));
    for (const group of options.groups) await consumersUnregisterWithRetry(connection.client, group).catch((error: unknown) => fail(connection, error));
    await Promise.race([Promise.allSettled([...connection.handlers]), connection.expired]);
    await connection.end();
    if (connection.signal.aborted) report(connection.signal.reason);
    if (connection.timeout && connection.signal.reason !== connection.timeout) report(connection.timeout);
  };

  // Keeps a connection online until the stop.
  const supervise = async (first: Connection): Promise<void> =>
  {
    let current = first;
    for (;;)
    {
      const next = await Promise.race([current.lost, stopRequested, current.full]);
      let failures = 0;
      if (next)
      {
        report(next);
        await current.end();
        failures = 1;
      }
      else
      {
        // A stop, or a connection that is full. After a stop, the loop below returns.
        await close(current);
      }
      for (;;)
      {
        if (stopping.signal.aborted) return;
        // A replacement connects at once. Only a failure makes the helper wait.
        if (failures) try
        {
          await wait(reconnectDelay(failures, { baseMilliseconds: base, capMilliseconds: cap }, random), stopping.signal);
        }
        catch (error)
        {
          if (stopping.signal.aborted) return;
          report(error);
        }
        if (stopping.signal.aborted) return;
        try
        {
          current = await open();
          break;
        }
        catch (error)
        {
          // After the time limit of the stop, the error is a result of the limit.
          report(newest?.timeout ?? error);
          failures += 1;
        }
      }
    }
  };

  const first = await open();
  const supervised = supervise(first).catch(report);
  let stopped: Promise<void> | undefined;
  return {
    stop({ timeoutMilliseconds }: StopOptions = {}): Promise<void>
    {
      if (timeoutMilliseconds !== undefined && !(timeoutMilliseconds > 0 && timeoutMilliseconds <= maxTimeoutMilliseconds))
      {
        return Promise.reject(new RangeError(`the time limit of the stop must be above 0 ms and at most ${maxTimeoutMilliseconds} ms: ${timeoutMilliseconds}`));
      }
      if (!stopped)
      {
        stopping.abort();
        stopped = supervised;
      }
      if (timeoutMilliseconds !== undefined)
      {
        const timer = setTimeout(() =>
        {
          if (!newest?.timeout) newest?.expire(timeoutMilliseconds);
        }, timeoutMilliseconds);
        void supervised.then(() => clearTimeout(timer));
      }
      return stopped;
    },
  };
}
