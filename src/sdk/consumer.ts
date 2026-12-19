import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "pg";
import type { EventNotification, UnregisteredNotification } from "./notifications.js";
import { listen } from "./notifications.js";
import {
  connectionsIdentify,
  consumersRegisterWithRetry,
  consumersUnregisterWithRetry,
} from "./routines.js";

// A consumer that connects again after a lost connection (RFC 0057, option G). After a loss it
// waits, then connects again as a new consumer: a new connection is a new consumer (ADR B05).
// Each call of the handler gets the client, the consumer ID and the stop signal of its own
// connection. The helper does not complete, confirm or finalize: the handler does, so the
// application keeps its own confirmation policy (SOP 0010, step 8).

// The client options of a consumer connection. The keepalives are the values of SOP 0010,
// step 1. node-postgres cannot set the interval or the count of the probes, so Node.js finds a
// silent loss on an idle connection after about 40 s (30 s, then 10 probes of 1 s). Each
// connection attempt has a time limit of 10 s, the cap of the wait.
export const consumerClientDefaults = {
  keepAlive: true,
  keepAliveInitialDelayMillis: 30_000,
  connectionTimeoutMillis: 10_000,
} as const;

export interface ConsumerContext
{
  // The client of this connection, for the SDK calls of the handler.
  client: Client;
  // The connection ID of this connection.
  consumerId: string;
  // Aborts when this connection is lost. The reason is a ConsumerConnectionLostError. A stop
  // does not abort it, because the work in flight finishes.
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
  // Gets each error: a lost connection, a failed connection attempt, an error of a handler.
  onError: (error: unknown) => void;
  // Called after each registration, also the first.
  onOnline?: (context: ConsumerContext) => void;
  // Another connection unregistered the consumer. Without it, onError gets a
  // ConsumerUnregisteredError. The helper does not register again.
  onUnregistered?: (
    notification: UnregisteredNotification,
    context: ConsumerContext,
  ) => void | Promise<void>;
  reconnect?: ReconnectOptions;
}

export interface Consumer
{
  // Unregisters the consumer from its groups, waits for the handlers of its connection, and
  // closes the connection. During a wait, it stops the wait. No connection follows. A second
  // call returns the same promise.
  stop(): Promise<void>;
}

// The reason of the stop signal, and the error that onError gets for a lost connection.
export class ConsumerConnectionLostError extends Error
{
  constructor(readonly consumerId: string | null, cause: unknown)
  {
    super(
      `the connection of consumer ${consumerId ?? "(not identified)"} was lost: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
    this.name = "ConsumerConnectionLostError";
  }
}

// The wait before a connection attempt, after the given number of failures. The ceiling is the
// base, doubled after each failure, at most the cap. The wait is from half the ceiling to the
// ceiling, so it is never zero, and consumers that lost the same server do not connect at the
// same time.
export function reconnectDelay(
  failures: number,
  options: Pick<ReconnectOptions, "baseMilliseconds" | "capMilliseconds"> = {},
  random: () => number = Math.random,
): number
{
  const base = options.baseMilliseconds ?? 200;
  const cap = options.capMilliseconds ?? 10_000;
  const ceiling = Math.min(cap, base * 2 ** Math.max(0, failures - 1));
  return Math.round(ceiling / 2 + random() * ceiling / 2);
}

// A statement that a lost connection rejects: the server ended the process (SQLSTATE class
// 57P) or the session (severity FATAL or PANIC). The severity can be a translation, so the
// code is also tested.
function isFatal(error: unknown): boolean
{
  if (error === null || typeof error !== "object") return false;
  const { severity, code } = error as { severity?: unknown; code?: unknown };
  return severity === "FATAL" || severity === "PANIC"
    || (typeof code === "string" && code.startsWith("57P"));
}

const ignore = (): void => undefined;

// One connection of the consumer, from its start to its end.
class Connection
{
  readonly controller = new AbortController();
  readonly handlers = new Set<Promise<void>>();
  readonly lost: Promise<ConsumerConnectionLostError>;
  consumerId: string | null = null;
  context?: ConsumerContext;
  unlisten?: () => Promise<void>;
  // Set just before the helper ends the client, so that the end is not a loss.
  closing = false;
  private markLost!: (reason: ConsumerConnectionLostError) => void;

  constructor(readonly client: Client)
  {
    this.lost = new Promise(resolve => void (this.markLost = resolve));
    // node-postgres can emit "error" two times and then "end" for one loss. The "error"
    // listener stays, so that no later error stops the process.
    client.on("error", error => this.lose(error));
    client.on("end", () => this.lose(new Error("the connection ended")));
  }

  // The loss starts at the first sign. The signal aborts at once, in the same call.
  lose(cause: unknown): void
  {
    if (this.closing || this.controller.signal.aborted) return;
    const reason = new ConsumerConnectionLostError(this.consumerId, cause);
    this.controller.abort(reason);
    this.markLost(reason);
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
  if (!options.groups.length) throw new RangeError("a consumer needs one or more groups");
  if (!(base > 0)) throw new RangeError(`the base wait must be above 0 ms: ${base}`);
  if (!(cap >= base))
    throw new RangeError(`the cap of the wait must be the base wait or more: ${cap} < ${base}`);
  const random = options.reconnect?.random ?? Math.random;
  const wait = options.reconnect?.wait
    ?? ((milliseconds: number, signal: AbortSignal) => sleep(milliseconds, undefined, { signal }));
  const stopping = new AbortController();
  const stopRequested = new Promise<null>(resolve =>
    stopping.signal.addEventListener("abort", () => resolve(null), { once: true })
  );

  // Connects, identifies, listens and registers. A failure ends the client and rejects.
  const open = async (): Promise<Connection> =>
  {
    const connection = new Connection(options.createClient());
    const { client } = connection;
    try
    {
      await client.connect();
      const consumerId = await connectionsIdentify(client);
      connection.consumerId = consumerId;
      const context: ConsumerContext = { client, consumerId, signal: connection.controller.signal };
      connection.context = context;
      const run = (notification: EventNotification): void =>
      {
        const handled: Promise<void> = Promise.resolve()
          .then(() => options.handler(notification, context))
          .catch((error: unknown) =>
          {
            if (isFatal(error)) connection.lose(error);
            // The error of a handler whose connection is lost is a result of the loss.
            else if (!context.signal.aborted) options.onError(error);
          })
          .finally(() => void connection.handlers.delete(handled));
        connection.handlers.add(handled);
      };
      const onUnregistered = options.onUnregistered;
      connection.unlisten = await listen(
        client,
        consumerId,
        run,
        options.onError,
        onUnregistered ? notification => onUnregistered(notification, context) : undefined,
      );
      for (const group of options.groups) await consumersRegisterWithRetry(client, group);
      options.onOnline?.(context);
      return connection;
    }
    catch (error)
    {
      // A registration can assign work before the next group fails.
      connection.lose(error);
      await connection.end();
      throw error;
    }
  };

  // The stop of a connection that is online. A loss during the stop aborts its signal.
  const close = async (connection: Connection): Promise<void> =>
  {
    const report = (error: unknown): void =>
    {
      if (!connection.controller.signal.aborted) options.onError(error);
    };
    await connection.unlisten?.().catch(report);
    for (const group of options.groups)
      await consumersUnregisterWithRetry(connection.client, group).catch(report);
    await Promise.allSettled([...connection.handlers]);
    await connection.end();
  };

  // Keeps a connection online until the stop.
  const supervise = async (first: Connection): Promise<void> =>
  {
    let current = first;
    for (;;)
    {
      const lost = await Promise.race([current.lost, stopRequested]);
      if (!lost)
      {
        await close(current);
        return;
      }
      options.onError(lost);
      await current.end();
      let failures = 1;
      for (;;)
      {
        try
        {
          await wait(
            reconnectDelay(failures, { baseMilliseconds: base, capMilliseconds: cap }, random),
            stopping.signal,
          );
        }
        catch
        {
          if (stopping.signal.aborted) return;
        }
        if (stopping.signal.aborted) return;
        try
        {
          current = await open();
          break;
        }
        catch (error)
        {
          options.onError(error);
          failures += 1;
        }
      }
    }
  };

  const first = await open();
  const supervised = supervise(first).catch((error: unknown) => options.onError(error));
  let stopped: Promise<void> | undefined;
  return {
    stop(): Promise<void>
    {
      if (!stopped)
      {
        stopping.abort();
        stopped = supervised;
      }
      return stopped;
    },
  };
}
