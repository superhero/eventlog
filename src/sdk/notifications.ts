import type { ClientBase, Notification } from 'pg';
import { consumerQueueReadGroups, eventRead } from './routines.js';
import type { JsonValue, Queryable } from './routines.js';
import { query } from './serial.js';

// A notification payload is a JSON array in one of four forms (SOP 0010, step 5):
// [event_id, aggregate, root, event, version, event_body, body_left_out, groups, attempt].
// When the payload does not fit, the body, then the names are left out as null. The groups
// are null when the list of this consumer does not fit in the smallest form, so null groups
// can also come with the names and the body. The attempt number is always there (RFC 0057).
export interface EventNotification
{
  eventId: string;
  aggregate: string | null;
  root: string | null;
  event: string | null;
  version: string;
  // Undefined when bodyLeftOut is true. A body that is JSON null arrives as null.
  eventBody: JsonValue | undefined;
  bodyLeftOut: boolean;
  // Null when the groups do not fit. A consumer always has a group.
  groups: string[] | null;
  // 1 for the first assignment. Above 1, a closed connection had the work before, and its
  // side effect can have started (RFC 0057).
  attempt: number;
}

export interface CompleteNotification
{
  eventId: string;
  aggregate: string;
  root: string;
  event: string;
  version: string;
  eventBody: JsonValue;
  groups: string[];
  attempt: number;
}

// A consumer that another connection unregisters, for example an administrator, gets a JSON
// object instead of an array (SOP 0010, step 9). It gets no more work in the group, and
// cannot confirm the work that the unregistration released. Register again, or stop.
export interface UnregisteredNotification
{
  // The "consumer unregistered" event.
  eventId: string;
  // Null when the name does not fit in a notification.
  consumerGroupName: string | null;
  consumerId: string;
  // The connection that unregistered the consumer.
  connectionId: string;
}

// Reported to onError when listen has no onUnregistered handler, so the signal is not lost.
export class ConsumerUnregisteredError extends Error
{
  constructor(readonly notification: UnregisteredNotification)
  {
    super(`consumer ${notification.consumerId} was unregistered from group ${notification.consumerGroupName ?? `of event ${notification.eventId}`} by connection ${notification.connectionId}`);
    this.name = 'ConsumerUnregisteredError';
  }
}

// The channel of a consumer. LISTEN quotes the channel, so its name keeps its case.
export function consumerChannel(consumerId: string): string
{
  return `consumer_${consumerId}`;
}

// Reads a work notification: an array of 9 values.
function parseWork(value: unknown[]): EventNotification
{
  if (value.length !== 9) throw new Error(`notification payload is not an array of 9 values: ${JSON.stringify(value)}`);
  const [eventId, aggregate, root, event, version, eventBody, bodyLeftOut, groups, attempt] = value as [string, string | null, string | null, string | null, string, JsonValue, boolean, string[] | null, number];
  // An event ID is text, because a JSON number can lose digits (RFC 0056).
  if (typeof eventId !== 'string') throw new Error(`notification has an event ID that is not text: ${JSON.stringify(value)}`);
  return { eventId, aggregate, root, event, version, eventBody: bodyLeftOut ? undefined : eventBody, bodyLeftOut, groups, attempt };
}

// Reads an unregistration notification: a JSON object.
function parseUnregistered(value: object): UnregisteredNotification
{
  const { event_id: eventId, consumer_group_name: consumerGroupName, consumer_id: consumerId, connection_id: connectionId } = value as { event_id: string; consumer_group_name: string | null; consumer_id: string; connection_id: string };
  return { eventId, consumerGroupName, consumerId, connectionId };
}

// Listens on the channel of the consumer, and calls the handler for each work notification.
// Listen before the consumer registers, because a registration can assign work at once. The
// returned function stops the listener.
// The handler is called for each notification at once, so the handlers run at the same time.
// The SDK sends its own statements on the client one after the other (serial.ts), so their
// calls do not overlap. Statements that your code sends with db.query are not in that chain.
// Do not send your own statements on this client while any SDK call runs on it. This includes
// the registration and onUnregistered. Send them on another connection. Handlers that run one
// at a time keep your own handler code in order, but they do not make direct statements safe.
// Do not open a transaction on this client. The SDK statements of other calls can run in it,
// and a confirmation in it does not commit until your COMMIT. The retry procedures do not
// commit: they run in the transaction of the caller (SOP 0010, step 5).
// An unregistration notification goes to onUnregistered. Without onUnregistered, it goes to
// onError as a ConsumerUnregisteredError.
// node-postgres sends a notification from its socket handler, so an error there would stop
// the process. A payload that does not parse, and an error or a rejection of the handler or of
// onUnregistered, go to onError. Without onError, the client emits them as "error", and
// Node.js stops when the client has no "error" listener. Thus always give onError.
export async function listen(db: ClientBase, consumerId: string, handler: (notification: EventNotification) => void | Promise<void>, onError?: (error: unknown) => void, onUnregistered?: (notification: UnregisteredNotification) => void | Promise<void>): Promise<() => Promise<void>>
{
  const channel = consumerChannel(consumerId);
  const report = (error: unknown): void =>
  {
    if (onError) onError(error);
    else db.emit('error', error);
  };
  const onNotification = (message: Notification): void =>
  {
    if (message.channel !== channel || message.payload === undefined) return;
    try
    {
      const value: unknown = JSON.parse(message.payload);
      if (Array.isArray(value)) Promise.resolve(handler(parseWork(value))).catch(report);
      else if (value !== null && typeof value === 'object')
      {
        const unregistered = parseUnregistered(value);
        if (onUnregistered) Promise.resolve(onUnregistered(unregistered)).catch(report);
        else report(new ConsumerUnregisteredError(unregistered));
      }
      else throw new Error(`notification payload is not an array or an object: ${message.payload}`);
    }
    catch (error)
    {
      report(error);
    }
  };
  db.on('notification', onNotification);
  try
  {
    await query(db, `LISTEN ${db.escapeIdentifier(channel)}`);
  }
  catch (error)
  {
    db.off('notification', onNotification);
    throw error;
  }
  return async () =>
  {
    db.off('notification', onNotification);
    await query(db, `UNLISTEN ${db.escapeIdentifier(channel)}`);
  };
}

// Raised by completeNotification when the event has no unconfirmed group of this consumer.
// The work is confirmed already, or another connection released it, for example when an
// administrator unregistered the consumer. Nothing changed, so a consumer can skip the
// notification.
export class UnassignedWorkError extends Error
{
  constructor(readonly eventId: string)
  {
    super(`event ${eventId} has no unconfirmed groups on this connection: complete a notification before you confirm it, on the consumer's connection`);
    this.name = 'UnassignedWorkError';
  }
}

// Reads the values that a notification left out. The body and the names need reader_log, on
// any connection that sees the committed state of the primary. The groups must be read on the
// consumer's connection.
export async function completeNotification(consumer: ClientBase, reader: Queryable, notification: EventNotification): Promise<CompleteNotification>
{
  let { aggregate, root, event, eventBody, groups } = notification;
  if (notification.bodyLeftOut)
  {
    const stored = await eventRead(reader, notification.eventId);
    if (!stored) throw new Error(`event ${notification.eventId} of a notification does not exist`);
    ({ aggregate, root, event, eventBody } = stored);
  }
  // The groups are read before the confirmation: the read leaves out the confirmed groups.
  groups ??= await consumerQueueReadGroups(consumer, notification.eventId);
  if (!groups?.length) throw new UnassignedWorkError(notification.eventId);
  if (aggregate === null || root === null || event === null || eventBody === undefined) throw new Error(`notification of event ${notification.eventId} has no names`);
  return { eventId: notification.eventId, aggregate, root, event, version: notification.version, eventBody, groups, attempt: notification.attempt };
}
