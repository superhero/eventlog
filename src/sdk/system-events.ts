import { logInsertBatchWithRetry, logInsertWithRetry } from './routines.js';
import type { JsonValue, Queryable } from './routines.js';

// The system events that a client appends with log_insert_with_retry. Each helper sets the
// aggregate, the event, the version and the root, and the contracts in sql/9-init.sql define
// the bodies. The system appends the other system events, or an entry point does.

// The same rule as normalize_lowercased_text in sql/3-functions.sql: trim, one space between
// words, lowercase. The root of a coordination event is the normalized name of its group or
// schedule, and log_insert_with_retry rejects another root (SQLSTATE 22023, RFC 0044).
// PostgreSQL trims only the ASCII white space, and lowercases with the collation of the
// database. Use ASCII names: the lowercase of other letters can be different.
export function normalizeName(value: string): string
{
  return value.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '').replace(/ {2,}/g, ' ').toLowerCase();
}

const coordination = 'system consumer coordination';

function append(db: Queryable, aggregate: string, root: string | null, event: string, eventBody: { [key: string]: JsonValue | undefined }): Promise<string>
{
  const body = Object.fromEntries(Object.entries(eventBody).filter(([, value]) => value !== undefined)) as { [key: string]: JsonValue };
  return logInsertWithRetry(db, { aggregate, root, event, version: '1.0', eventBody: body });
}

// The batch form of append: one system event for many roots and bodies, in one call (RFC
// 0052). Each bulk helper below is the batch form of the helper above it, and returns the
// event IDs in the order of the items.
function appendBatch(db: Queryable, aggregate: string, event: string, items: { root: string | null; body: { [key: string]: JsonValue | undefined } }[]): Promise<string[]>
{
  return logInsertBatchWithRetry(db, {
    aggregate, event, version: '1.0',
    items: items.map(({ root, body }) => ({ root, eventBody: Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) as { [key: string]: JsonValue } })),
  });
}

export interface ContractRegistration
{
  aggregate: string;
  event: string;
  // A JSON Schema, or an Avro schema when the format is avro.
  schema: JsonValue;
  format?: 'json-schema' | 'avro';
  // The system allocates the version: 1.0 for a new contract, else the next minor version, or
  // the next major version for a major change (ADR D05).
  change?: 'major' | 'minor';
  // An idempotent contract stores one event of this aggregate and event name in each root, in
  // any version. A later append to a root that has the event is skipped and is not published,
  // and the call returns the ID of the event that exists, with no error. Such an append needs
  // READ COMMITTED (SQLSTATE 25000). All versions of an event have the same value: without it,
  // a new version takes the value of the registered versions, or false when none is registered.
  // A different value raises SQLSTATE 22023 (RFC 0057).
  idempotent?: boolean;
}

// Needs writer_log or publisher_log, in READ COMMITTED (SQLSTATE 25000). The system sets the
// root to aggregate.event.version.
export function registerContract(db: Queryable, contract: ContractRegistration): Promise<string>
{
  return append(db, 'system contract', null, 'contract registered', { aggregate: contract.aggregate, event: contract.event, schema: contract.schema, format: contract.format, change: contract.change, idempotent: contract.idempotent });
}

export function registerContracts(db: Queryable, contracts: ContractRegistration[]): Promise<string[]>
{
  return appendBatch(db, 'system contract', 'contract registered', contracts.map(contract => ({ root: null, body: { aggregate: contract.aggregate, event: contract.event, schema: contract.schema, format: contract.format, change: contract.change, idempotent: contract.idempotent } })));
}

// A removed version is never given out again. A removal of a contract that does not exist
// raises SQLSTATE 42704.
export function removeContract(db: Queryable, contract: { aggregate: string; event: string; version: string }): Promise<string>
{
  return append(db, 'system contract', null, 'contract removed', { aggregate: contract.aggregate, event: contract.event, version: contract.version });
}

export function removeContracts(db: Queryable, contracts: { aggregate: string; event: string; version: string }[]): Promise<string[]>
{
  return appendBatch(db, 'system contract', 'contract removed', contracts.map(contract => ({ root: null, body: { aggregate: contract.aggregate, event: contract.event, version: contract.version } })));
}

// The patterns are lquery patterns, for example `order.*` or `created|updated` (ADR E01).
export interface Subscription
{
  consumerGroupName: string;
  aggregate: string;
  event: string;
  version: string;
}

// What a closed connection does with the unfinished work of a subscription (RFC 0057):
// - NO_RECOVERY: all of it becomes a dead letter;
// - ACK_RECOVERY: unconfirmed work goes back to the group, and confirmed work becomes a dead
//   letter. The default;
// - DLQ_RECOVERY: confirmed work also goes back, until the limit, except work that has a
//   deadline, which becomes a dead letter.
export type RecoveryMode = 'NO_RECOVERY' | 'ACK_RECOVERY' | 'DLQ_RECOVERY';

// The recovery limit is the number of times that work goes back to the group, 1 to 1000,
// default 3. After it, the work becomes a dead letter.
export interface SubscriptionRegistration extends Subscription
{
  recoveryMode?: RecoveryMode;
  recoveryLimit?: number;
}

// A mode or a limit that is left out is left out of the event, so the default applies.
function subscriptionBody(subscription: SubscriptionRegistration): { [key: string]: JsonValue | undefined }
{
  return { consumer_group_name: subscription.consumerGroupName, aggregate: subscription.aggregate, event: subscription.event, version: subscription.version, recovery_mode: subscription.recoveryMode, recovery_limit: subscription.recoveryLimit };
}

export function registerSubscription(db: Queryable, subscription: SubscriptionRegistration): Promise<string>
{
  return append(db, coordination, normalizeName(subscription.consumerGroupName), 'consumer group subscription registered', subscriptionBody(subscription));
}

export function registerSubscriptions(db: Queryable, subscriptions: SubscriptionRegistration[]): Promise<string[]>
{
  return appendBatch(db, coordination, 'consumer group subscription registered', subscriptions.map(subscription => ({ root: normalizeName(subscription.consumerGroupName), body: subscriptionBody(subscription) })));
}

export function removeSubscription(db: Queryable, subscription: Subscription): Promise<string>
{
  return append(db, coordination, normalizeName(subscription.consumerGroupName), 'consumer group subscription removed',
    { consumer_group_name: subscription.consumerGroupName, aggregate: subscription.aggregate, event: subscription.event, version: subscription.version });
}

export function removeSubscriptions(db: Queryable, subscriptions: Subscription[]): Promise<string[]>
{
  return appendBatch(db, coordination, 'consumer group subscription removed', subscriptions.map(subscription => ({ root: normalizeName(subscription.consumerGroupName), body: { consumer_group_name: subscription.consumerGroupName, aggregate: subscription.aggregate, event: subscription.event, version: subscription.version } })));
}

// Needs pacer_consumer_group, and writer_log or publisher_log. events is 1 to 1000 and seconds
// 1 to 86400.
export function paceConsumerGroup(db: Queryable, pace: { consumerGroupName: string; events: number; seconds: number }): Promise<string>
{
  return append(db, coordination, normalizeName(pace.consumerGroupName), 'consumer group paced', { consumer_group_name: pace.consumerGroupName, events: pace.events, seconds: pace.seconds });
}

export function paceConsumerGroups(db: Queryable, paces: { consumerGroupName: string; events: number; seconds: number }[]): Promise<string[]>
{
  return appendBatch(db, coordination, 'consumer group paced', paces.map(pace => ({ root: normalizeName(pace.consumerGroupName), body: { consumer_group_name: pace.consumerGroupName, events: pace.events, seconds: pace.seconds } })));
}

export function unpaceConsumerGroup(db: Queryable, consumerGroupName: string): Promise<string>
{
  return append(db, coordination, normalizeName(consumerGroupName), 'consumer group unpaced', { consumer_group_name: consumerGroupName });
}

export function unpaceConsumerGroups(db: Queryable, consumerGroupNames: string[]): Promise<string[]>
{
  return appendBatch(db, coordination, 'consumer group unpaced', consumerGroupNames.map(name => ({ root: normalizeName(name), body: { consumer_group_name: name } })));
}

// The limits of the work that a consumer group holds (RFC 0069). Each is 1 to 1000. Unconfirmed
// work is assigned and not confirmed, ongoing work is confirmed and not finished, and unfinished
// work is both.
export interface LimitRegistration
{
  consumerGroupName: string;
  // For each consumer of the group. Without consumerUnconfirmed, it is 1.
  consumerUnconfirmed?: number;
  consumerOngoing?: number;
  consumerUnfinished?: number;
  // For the whole group.
  groupUnconfirmed?: number;
  groupOngoing?: number;
  groupUnfinished?: number;
}

const limitBody = (limits: LimitRegistration): { [key: string]: JsonValue | undefined } => ({
  consumer_group_name: limits.consumerGroupName, consumer_unconfirmed: limits.consumerUnconfirmed, consumer_ongoing: limits.consumerOngoing, consumer_unfinished: limits.consumerUnfinished,
  group_unconfirmed: limits.groupUnconfirmed, group_ongoing: limits.groupOngoing, group_unfinished: limits.groupUnfinished,
});

// Needs limiter_consumer_group, and writer_log or publisher_log. It replaces all limits of the
// group: a limit that is left out is no limit. At least one limit is necessary. The group cannot be
// "index builder".
export function limitConsumerGroup(db: Queryable, limits: LimitRegistration): Promise<string>
{
  return append(db, coordination, normalizeName(limits.consumerGroupName), 'consumer group limited', limitBody(limits));
}

export function limitConsumerGroups(db: Queryable, limits: LimitRegistration[]): Promise<string[]>
{
  return appendBatch(db, coordination, 'consumer group limited', limits.map(item => ({ root: normalizeName(item.consumerGroupName), body: limitBody(item) })));
}

// Removes all limits of the group. Each consumer keeps the limit of one unconfirmed event.
export function unlimitConsumerGroup(db: Queryable, consumerGroupName: string): Promise<string>
{
  return append(db, coordination, normalizeName(consumerGroupName), 'consumer group unlimited', { consumer_group_name: consumerGroupName });
}

export function unlimitConsumerGroups(db: Queryable, consumerGroupNames: string[]): Promise<string[]>
{
  return appendBatch(db, coordination, 'consumer group unlimited', consumerGroupNames.map(name => ({ root: normalizeName(name), body: { consumer_group_name: name } })));
}

export interface Schedule
{
  scheduleName: string;
  // The event that each run publishes.
  aggregate: string;
  root: string;
  event: string;
  version: string;
  body: { [key: string]: JsonValue };
  dueAt: Date;
  intervalSeconds: number;
  deadlineSeconds?: number;
}

// Needs scheduler_log and publisher_log.
export function registerSchedule(db: Queryable, schedule: Schedule): Promise<string>
{
  return append(db, coordination, normalizeName(schedule.scheduleName), 'schedule registered', {
    schedule_name: schedule.scheduleName, aggregate: schedule.aggregate, root: schedule.root, event: schedule.event, version: schedule.version,
    body: schedule.body, due_at: schedule.dueAt.toISOString(), interval_seconds: schedule.intervalSeconds, deadline_seconds: schedule.deadlineSeconds,
  });
}

export function registerSchedules(db: Queryable, schedules: Schedule[]): Promise<string[]>
{
  return appendBatch(db, coordination, 'schedule registered', schedules.map(schedule => ({
    root: normalizeName(schedule.scheduleName),
    body: {
      schedule_name: schedule.scheduleName, aggregate: schedule.aggregate, root: schedule.root, event: schedule.event, version: schedule.version,
      body: schedule.body, due_at: schedule.dueAt.toISOString(), interval_seconds: schedule.intervalSeconds, deadline_seconds: schedule.deadlineSeconds,
    },
  })));
}

// Needs scheduler_log and publisher_log. The published runs stay queued.
export function removeSchedule(db: Queryable, scheduleName: string): Promise<string>
{
  return append(db, coordination, normalizeName(scheduleName), 'schedule removed', { schedule_name: scheduleName });
}

export function removeSchedules(db: Queryable, scheduleNames: string[]): Promise<string[]>
{
  return appendBatch(db, coordination, 'schedule removed', scheduleNames.map(name => ({ root: normalizeName(name), body: { schedule_name: name } })));
}

export type StructureEvent =
  | 'table created' | 'table dropped'
  | 'index created' | 'index dropped'
  | 'function created' | 'function dropped'
  | 'procedure created' | 'procedure dropped'
  | 'trigger created' | 'trigger dropped'
  | 'routine replaced'
  | 'job scheduled' | 'job unscheduled';

export interface Structure
{
  // The object name, which is also the root.
  name: string;
  definition: string;
  // Only for "function created", "procedure created" and "routine replaced".
  grantedTo?: string[];
}

// Needs deriver_log. A concurrent index build goes through concurrentIndexesScheduleWithRetry.
export function appendStructureEvent(db: Queryable, event: StructureEvent, structure: Structure): Promise<string>
{
  return append(db, 'system derived behavior', structure.name, event, { name: structure.name, definition: structure.definition, granted_to: structure.grantedTo });
}

export function appendStructureEvents(db: Queryable, event: StructureEvent, structures: Structure[]): Promise<string[]>
{
  return appendBatch(db, 'system derived behavior', event, structures.map(structure => ({ root: structure.name, body: { name: structure.name, definition: structure.definition, granted_to: structure.grantedTo } })));
}
