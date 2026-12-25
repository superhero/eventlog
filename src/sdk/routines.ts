import pg from 'pg';
import type { ClientBase, CustomTypesConfig, Pool, QueryResultRow } from 'pg';
import { query } from './serial.js';

// One function for each routine that a lineage file grants to a client role (`-- granted_to:`).
// Each call names its parameters, so a renamed parameter fails at once, not with a wrong value.
// make lint compares this file with the grants in lineage/ (qa/sdk-coverage.js).

// A pool sends each call on a free connection. The consumer calls must use the consumer's own
// connection, because the connection ID is the consumer ID (ADR B05, SOP 0010).
export type Queryable = Pool | ClientBase;

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface LogEvent
{
  aggregate: string;
  // The instance ID of the aggregate root (RFC 0044).
  root: string;
  event: string;
  version: string;
  eventBody: JsonValue;
}

export interface LoggedEvent
{
  eventId: string;
  aggregate: string;
  root: string;
  event: string;
  version: string;
  eventBody: JsonValue;
  pgSessionUser: string;
  connectionId: string | null;
  // The time of the append (RFC 0056).
  recordedAt: Date;
}

export interface QueueFilter
{
  aggregateFilter?: string;
  groupFilter?: string;
  rowLimit?: number;
}

export interface ConsumerQueueFilter extends QueueFilter
{
  consumerFilter?: string;
}

export type DeadLetterSortColumn = 'dead lettered' | 'aggregate' | 'root' | 'event' | 'consumer group';

export interface DeadLetterFilter extends ConsumerQueueFilter
{
  handledFilter?: boolean;
  // The dead-lettered time by default, oldest first (RFC 0053).
  sortColumn?: DeadLetterSortColumn;
  descending?: boolean;
}

export interface OngoingWork
{
  eventId: string;
  aggregate: string;
  consumerGroupName: string;
  consumerId: string;
  consumerAssignedQueuedEvent: Date;
  consumerConfirmedQueuedEvent: Date;
  consumerDueQueuedEvent: Date | null;
  consumerDeadlineQueuedEvent: Date | null;
}

export interface UnconfirmedWork
{
  eventId: string;
  aggregate: string;
  consumerGroupName: string;
  consumerId: string;
  consumerAssignedQueuedEvent: Date;
  latencyMilliseconds: number;
  consumerDueQueuedEvent: Date | null;
  consumerDeadlineQueuedEvent: Date | null;
}

export interface UnassignedWork
{
  eventId: string;
  aggregate: string;
  consumerGroupName: string;
  latencyMilliseconds: number;
  consumerDueQueuedEvent: Date | null;
  consumerDeadlineQueuedEvent: Date | null;
}

export interface DeadLetter
{
  eventId: string;
  aggregate: string;
  root: string;
  event: string;
  // The time of the event in the log.
  recorded: Date;
  consumerGroupName: string;
  consumerId: string;
  consumerAssignedQueuedEvent: Date;
  // Null for unconfirmed work that became a dead letter (RFC 0057).
  consumerConfirmedQueuedEvent: Date | null;
  consumerDeadLetteredQueuedEvent: Date;
  consumerHandledQueuedEvent: Date | null;
  consumerDueQueuedEvent: Date | null;
  consumerDeadlineQueuedEvent: Date | null;
}

export interface ExpiredWork
{
  eventId: string;
  aggregate: string;
  consumerGroupName: string;
  consumerDueQueuedEvent: Date | null;
  consumerDeadlineQueuedEvent: Date;
  consumerExpiredQueuedEvent: Date;
}

export type IndexAction = 'create' | 'drop';

type Row = QueryResultRow;

async function rows<R extends Row>(db: Queryable, text: string, values: unknown[]): Promise<R[]>
{
  return (await query<R>(db, text, values)).rows;
}

async function eventIdOf(db: Queryable, text: string, values: unknown[]): Promise<string>
{
  const [row] = await rows<{ event_id: string }>(db, text, values);
  if (!row) throw new Error(`${text} returned no event_id`);
  return row.event_id;
}

// Only the given filters are sent, so the defaults of the routine apply to the others, for
// example row_limit 100.
function namedArguments(entries: [string, unknown][]): { list: string; values: unknown[] }
{
  const given = entries.filter(([, value]) => value !== undefined);
  return {
    list: given.map(([name], index) => `${name} => $${index + 1}`).join(', '),
    values: given.map(([, value]) => value),
  };
}

async function list<R extends Row>(db: Queryable, routine: string, columns: string, entries: [string, unknown][]): Promise<R[]>
{
  const { list: named, values } = namedArguments(entries);
  return rows<R>(db, `SELECT ${columns} FROM ${routine} (${named})`, values);
}

const date = (value: unknown): Date | null => value === null ? null : value as Date;

// The lists return latency as an INTERVAL. The SDK returns milliseconds, because pg gives an
// interval as an object without a standard type.
const latency = 'pg_catalog.date_part(\'epoch\', latency) * 1000 AS latency_ms';

// log_insert_with_retry: writer_log, publisher_log, deriver_log. A publisher can append only
// to the system aggregates.
// The system sets the root of a contract event, so the root is null only there.
export function logInsertWithRetry(db: Queryable, event: Omit<LogEvent, 'root'> & { root: string | null }): Promise<string>
{
  return eventIdOf(db, 'CALL log_insert_with_retry (aggregate => $1, root => $2, event => $3, version => $4, event_body => $5::JSONB, event_id => NULL)',
    [event.aggregate, event.root, event.event, event.version, JSON.stringify(event.eventBody)]);
}

// log_insert_and_queue_with_retry: publisher_log.
export function logInsertAndQueueWithRetry(db: Queryable, event: LogEvent): Promise<string>
{
  return eventIdOf(db, 'CALL log_insert_and_queue_with_retry (aggregate => $1, root => $2, event => $3, version => $4, event_body => $5::JSONB, event_id => NULL)',
    [event.aggregate, event.root, event.event, event.version, JSON.stringify(event.eventBody)]);
}

// log_insert_and_queue_due_with_retry: publisher_log. The deadline must be after the due time.
export function logInsertAndQueueDueWithRetry(db: Queryable, event: LogEvent & { dueAt: Date; deadlineAt?: Date | null }): Promise<string>
{
  return eventIdOf(db, 'CALL log_insert_and_queue_due_with_retry (aggregate => $1, root => $2, event => $3, version => $4, event_body => $5::JSONB, due_at => $6, deadline_at => $7, event_id => NULL)',
    [event.aggregate, event.root, event.event, event.version, JSON.stringify(event.eventBody), event.dueAt, event.deadlineAt ?? null]);
}

export interface BatchItem
{
  // The instance ID of the aggregate root (RFC 0044).
  root: string;
  eventBody: JsonValue;
}

export interface BatchEvents
{
  aggregate: string;
  event: string;
  version: string;
  items: BatchItem[];
}

export interface DueBatchItem extends BatchItem
{
  dueAt: Date;
  deadlineAt?: Date | null;
}

// node-postgres reads a NUMERIC[] as numbers, which lose digits above 2^53. The event IDs of a
// batch are read as text (RFC 0056).
// A NUMERIC needs no quotes in the text of an array, so a split on the commas is exact.
const numericArrayAsText: CustomTypesConfig = { getTypeParser: ((oid: number, format?: 'text' | 'binary') => oid === 1231 && format !== 'binary' ? (value: string) => value === '{}' ? [] : value.slice(1, -1).split(',').map(entry => entry === 'NULL' ? null : entry) : pg.types.getTypeParser(oid, format)) as CustomTypesConfig['getTypeParser'] };

async function eventIdsOf(db: Queryable, text: string, values: unknown[]): Promise<string[]>
{
  const [row] = (await query<{ event_ids: string[] }>(db, text, values, numericArrayAsText)).rows;
  if (!row) throw new Error(`${text} returned no event_ids`);
  return row.event_ids;
}

// A batch is one event with many roots and bodies (RFC 0052). The event IDs have the order of
// the items. node-postgres sends a JSONB[] as text, so each body is sent as JSON text.
const roots = (items: { root: string | null }[]): (string | null)[] => items.map(item => item.root);
const bodies = (items: { eventBody: JsonValue }[]): string[] => items.map(item => JSON.stringify(item.eventBody));

// log_insert_batch_with_retry: writer_log, publisher_log, deriver_log. The batch form of
// logInsertWithRetry, with the same rules: only the root of a contract event is null.
export function logInsertBatchWithRetry(db: Queryable, batch: Omit<BatchEvents, 'items'> & { items: (Omit<BatchItem, 'root'> & { root: string | null })[] }): Promise<string[]>
{
  return eventIdsOf(db, 'CALL log_insert_batch_with_retry (aggregate => $1, roots => $2::TEXT[], event => $3, version => $4, event_bodies => $5::JSONB[], event_ids => NULL)',
    [batch.aggregate, roots(batch.items), batch.event, batch.version, bodies(batch.items)]);
}

// log_insert_and_queue_batch_with_retry: publisher_log.
export function logInsertAndQueueBatchWithRetry(db: Queryable, batch: BatchEvents): Promise<string[]>
{
  return eventIdsOf(db, 'CALL log_insert_and_queue_batch_with_retry (aggregate => $1, roots => $2::TEXT[], event => $3, version => $4, event_bodies => $5::JSONB[], event_ids => NULL)',
    [batch.aggregate, roots(batch.items), batch.event, batch.version, bodies(batch.items)]);
}

// log_insert_and_queue_due_batch_with_retry: publisher_log. Each deadline must be after its
// due time.
export function logInsertAndQueueDueBatchWithRetry(db: Queryable, batch: Omit<BatchEvents, 'items'> & { items: DueBatchItem[] }): Promise<string[]>
{
  return eventIdsOf(db, 'CALL log_insert_and_queue_due_batch_with_retry (aggregate => $1, roots => $2::TEXT[], event => $3, version => $4, event_bodies => $5::JSONB[], due_ats => $6::TIMESTAMPTZ[], deadline_ats => $7::TIMESTAMPTZ[], event_ids => NULL)',
    [batch.aggregate, roots(batch.items), batch.event, batch.version, bodies(batch.items), batch.items.map(item => item.dueAt), batch.items.map(item => item.deadlineAt ?? null)]);
}

// event_read: reader_log. It returns null when no event has the ID.
export async function eventRead(db: Queryable, eventId: string): Promise<LoggedEvent | null>
{
  const [row] = await rows(db, 'SELECT event_id, aggregate, root, event, version, event_body, pg_session_user, connection_id, recorded_at FROM event_read (event_id => $1)', [eventId]);
  if (!row) return null;
  return {
    eventId: row.event_id, aggregate: row.aggregate, root: row.root, event: row.event, version: row.version,
    eventBody: row.event_body, pgSessionUser: row.pg_session_user, connectionId: row.connection_id, recordedAt: row.recorded_at,
  };
}

export interface IdentifiedConnection
{
  // It is also the consumer ID.
  connectionId: string;
  // The notification channel of the consumer, for listen. Keep it private (ADR E03).
  channel: string;
}

// connections_identify: writer_log, publisher_log. It records the connection, and returns its
// ID and its notification channel. A second call returns the same values.
export async function connectionsIdentify(db: ClientBase): Promise<IdentifiedConnection>
{
  const [row] = await rows<{ connection_id: string; channel: string }>(db, 'CALL connections_identify (connection_id => NULL, channel => NULL)', []);
  if (!row) throw new Error('connections_identify returned no connection_id');
  return { connectionId: row.connection_id, channel: row.channel };
}

// connections_current: writer_log, publisher_log, reader_log, reader_consumer_queue. It returns
// null when the connection is not recorded.
export async function connectionsCurrent(db: ClientBase): Promise<string | null>
{
  const [row] = await rows<{ connection_id: string | null }>(db, 'SELECT connections_current () AS connection_id', []);
  return row?.connection_id ?? null;
}

// consumers_register_with_retry: writer_log, publisher_log.
export function consumersRegisterWithRetry(db: ClientBase, consumerGroupName: string): Promise<string>
{
  return eventIdOf(db, 'CALL consumers_register_with_retry (consumer_group_name => $1, event_id => NULL)', [consumerGroupName]);
}

// consumers_unregister_with_retry: writer_log, publisher_log.
export function consumersUnregisterWithRetry(db: ClientBase, consumerGroupName: string): Promise<string>
{
  return eventIdOf(db, 'CALL consumers_unregister_with_retry (consumer_group_name => $1, event_id => NULL)', [consumerGroupName]);
}

// consumers_unregister_other_with_retry: writer_log, publisher_log. An administrator
// unregisters another online consumer and releases its unconfirmed work (RFC 0051). Needs
// READ COMMITTED, else SQLSTATE 25000.
export function consumersUnregisterOtherWithRetry(db: Queryable, consumerGroupName: string, consumerId: string): Promise<string>
{
  return eventIdOf(db, 'CALL consumers_unregister_other_with_retry (consumer_group_name => $1, consumer_id => $2, event_id => NULL)', [consumerGroupName, consumerId]);
}

// consumers_confirm_with_retry: writer_log, publisher_log. When a limit of the ongoing work of the
// group is full, it fails with SQLSTATE 53400 and stores nothing (RFC 0069). confirmWhenAdmitted
// waits for a slot.
export function consumersConfirmWithRetry(db: ClientBase, consumerGroupName: string, confirmedEventId: string): Promise<string>
{
  return eventIdOf(db, 'CALL consumers_confirm_with_retry (consumer_group_name => $1, confirmed_event_id => $2, event_id => NULL)', [consumerGroupName, confirmedEventId]);
}

// consumers_finalize_with_retry: writer_log, publisher_log. Call it on the consumer's connection,
// after the confirmation, when the work is done. In a group with limits, it also gives waiting
// work to the free consumers (RFC 0069).
export function consumersFinalizeWithRetry(db: ClientBase, consumerGroupName: string, finalizedEventId: string): Promise<string>
{
  return eventIdOf(db, 'CALL consumers_finalize_with_retry (consumer_group_name => $1, finalized_event_id => $2, event_id => NULL)', [consumerGroupName, finalizedEventId]);
}

// consumers_handle_dead_letter_with_retry: writer_log, publisher_log. Any connection can
// handle a dead letter, and the event references it (RFC 0051).
export function consumersHandleDeadLetterWithRetry(db: Queryable, consumerGroupName: string, deadLetterEventId: string): Promise<string>
{
  return eventIdOf(db, 'CALL consumers_handle_dead_letter_with_retry (consumer_group_name => $1, dead_letter_event_id => $2, event_id => NULL)', [consumerGroupName, deadLetterEventId]);
}

// consumer_queue_read_groups: writer_log, publisher_log. It reads the groups of a notification
// whose groups did not fit, on the connection that got the notification.
export async function consumerQueueReadGroups(db: ClientBase, eventId: string): Promise<string[] | null>
{
  const [row] = await rows<{ groups: string[] | null }>(db, 'SELECT consumer_queue_read_groups (event_id => $1) AS groups', [eventId]);
  return row?.groups ?? null;
}

// concurrent_indexes_schedule_with_retry: indexer_log.
export function concurrentIndexesScheduleWithRetry(db: Queryable, indexName: string, action: IndexAction, definition: string): Promise<string>
{
  return eventIdOf(db, 'CALL concurrent_indexes_schedule_with_retry (index_name => $1, action => $2, definition => $3, event_id => NULL)', [indexName, action, definition]);
}

// consumer_queue_read_ongoing: reader_consumer_queue.
export async function consumerQueueReadOngoing(db: Queryable, filter: ConsumerQueueFilter = {}): Promise<OngoingWork[]>
{
  const result = await list(db, 'consumer_queue_read_ongoing', '*', [['aggregate_filter', filter.aggregateFilter], ['group_filter', filter.groupFilter], ['consumer_filter', filter.consumerFilter], ['row_limit', filter.rowLimit]]);
  return result.map(row => ({
    eventId: row.event_id, aggregate: row.aggregate, consumerGroupName: row.consumer_group_name, consumerId: row.consumer_id,
    consumerAssignedQueuedEvent: row.consumer_assigned_queued_event, consumerConfirmedQueuedEvent: row.consumer_confirmed_queued_event,
    consumerDueQueuedEvent: date(row.consumer_due_queued_event), consumerDeadlineQueuedEvent: date(row.consumer_deadline_queued_event),
  }));
}

// consumer_queue_read_unconfirmed: reader_consumer_queue.
export async function consumerQueueReadUnconfirmed(db: Queryable, filter: ConsumerQueueFilter = {}): Promise<UnconfirmedWork[]>
{
  const result = await list(db, 'consumer_queue_read_unconfirmed', `*, ${latency}`, [['aggregate_filter', filter.aggregateFilter], ['group_filter', filter.groupFilter], ['consumer_filter', filter.consumerFilter], ['row_limit', filter.rowLimit]]);
  return result.map(row => ({
    eventId: row.event_id, aggregate: row.aggregate, consumerGroupName: row.consumer_group_name, consumerId: row.consumer_id,
    consumerAssignedQueuedEvent: row.consumer_assigned_queued_event, latencyMilliseconds: row.latency_ms,
    consumerDueQueuedEvent: date(row.consumer_due_queued_event), consumerDeadlineQueuedEvent: date(row.consumer_deadline_queued_event),
  }));
}

// consumer_queue_read_unassigned: reader_consumer_queue.
export async function consumerQueueReadUnassigned(db: Queryable, filter: QueueFilter = {}): Promise<UnassignedWork[]>
{
  const result = await list(db, 'consumer_queue_read_unassigned', `*, ${latency}`, [['aggregate_filter', filter.aggregateFilter], ['group_filter', filter.groupFilter], ['row_limit', filter.rowLimit]]);
  return result.map(row => ({
    eventId: row.event_id, aggregate: row.aggregate, consumerGroupName: row.consumer_group_name, latencyMilliseconds: row.latency_ms,
    consumerDueQueuedEvent: date(row.consumer_due_queued_event), consumerDeadlineQueuedEvent: date(row.consumer_deadline_queued_event),
  }));
}

// consumer_queue_read_dead_letters: reader_consumer_queue. By default it lists the dead
// letters that are not handled, oldest first.
export async function consumerQueueReadDeadLetters(db: Queryable, filter: DeadLetterFilter = {}): Promise<DeadLetter[]>
{
  const result = await list(db, 'consumer_queue_read_dead_letters', '*', [['aggregate_filter', filter.aggregateFilter], ['group_filter', filter.groupFilter], ['consumer_filter', filter.consumerFilter], ['row_limit', filter.rowLimit], ['handled_filter', filter.handledFilter], ['sort_column', filter.sortColumn], ['descending', filter.descending]]);
  return result.map(row => ({
    eventId: row.event_id, aggregate: row.aggregate, root: row.root, event: row.event, recorded: row.recorded, consumerGroupName: row.consumer_group_name, consumerId: row.consumer_id,
    consumerAssignedQueuedEvent: row.consumer_assigned_queued_event, consumerConfirmedQueuedEvent: date(row.consumer_confirmed_queued_event),
    consumerDeadLetteredQueuedEvent: row.consumer_dead_lettered_queued_event, consumerHandledQueuedEvent: date(row.consumer_handled_queued_event),
    consumerDueQueuedEvent: date(row.consumer_due_queued_event), consumerDeadlineQueuedEvent: date(row.consumer_deadline_queued_event),
  }));
}

// consumer_queue_read_expired: reader_consumer_queue.
export async function consumerQueueReadExpired(db: Queryable, filter: QueueFilter = {}): Promise<ExpiredWork[]>
{
  const result = await list(db, 'consumer_queue_read_expired', '*', [['aggregate_filter', filter.aggregateFilter], ['group_filter', filter.groupFilter], ['row_limit', filter.rowLimit]]);
  return result.map(row => ({
    eventId: row.event_id, aggregate: row.aggregate, consumerGroupName: row.consumer_group_name,
    consumerDueQueuedEvent: date(row.consumer_due_queued_event), consumerDeadlineQueuedEvent: row.consumer_deadline_queued_event,
    consumerExpiredQueuedEvent: row.consumer_expired_queued_event,
  }));
}

export interface Contract
{
  aggregate: string;
  event: string;
  version: string;
  format: 'json-schema' | 'avro';
  schema: JsonValue;
  // An append to a root that already has this event is skipped, and returns the ID of that
  // event (RFC 0057).
  idempotent: boolean;
}

export interface SubscriptionPatterns
{
  consumerGroupName: string;
  aggregatePattern: string;
  eventPattern: string;
  versionPattern: string;
  recoveryMode: 'NO_RECOVERY' | 'ACK_RECOVERY' | 'DLQ_RECOVERY';
  recoveryLimit: number;
}

export interface Pace
{
  consumerGroupName: string;
  paceEvents: number;
  paceSeconds: number;
}

// The limits of the unfinished work of a consumer group (RFC 0069). Null is no limit.
export interface Limits
{
  consumerGroupName: string;
  // For each consumer of the group.
  consumerUnconfirmed: number;
  consumerOngoing: number | null;
  consumerUnfinished: number | null;
  // For the whole group.
  groupUnconfirmed: number | null;
  groupOngoing: number | null;
  groupUnfinished: number | null;
}

export interface OnlineConsumer
{
  consumerGroupName: string;
  consumerId: string;
  consumerOnline: Date;
  pgSessionUser: string;
}

export interface Root
{
  root: string;
  lastEvent: string;
  created: Date;
  updated: Date;
}

// The roots are in root order, and a page starts after afterRoot, the last root of the page
// before it (RFC 0055). With descending, the roots are in reverse order, and a page starts
// before afterRoot. Thus the first root of a page gives the page before it, in reverse.
export interface RootFilter
{
  aggregate: string;
  afterRoot?: string;
  descending?: boolean;
  rowLimit?: number;
}

export interface TimelineEvent
{
  eventId: string;
  event: string;
  version: string;
  eventBody: JsonValue;
  recorded: Date;
  // A dead letter in at least one consumer group, handled or not.
  deadLettered: boolean;
}

export interface DailyEvents
{
  // The UTC day, as YYYY-MM-DD.
  day: string;
  aggregate: string;
  events: number;
  // The events that one consumer group or more got in its queue.
  eventsOneGroup: number;
  // The events that two consumer groups or more got.
  eventsManyGroups: number;
}

export interface DeadLetterCount
{
  aggregate: string;
  deadLetters: number;
  // The same number of days before them.
  formerDeadLetters: number;
}

export interface AssignmentTime
{
  aggregate: string;
  event: string;
  consumerGroupName: string;
  p50Milliseconds: number;
  p95Milliseconds: number;
  // One value for each day, oldest first, null on a day without assignments.
  dailyP95Milliseconds: (number | null)[];
}

export interface PaceUse
{
  consumerGroupName: string;
  paceEvents: number;
  paceSeconds: number;
  peakEvents: number;
}

export interface WeeklyGrowth
{
  // The Monday of the UTC week, as YYYY-MM-DD.
  week: string;
  events: number;
  bytes: number;
}

// pg gives a BIGINT as a string, and a DATE as a Date in local time. The reads cast a day to
// text, so the day does not move with the time zone of the client.
const count = (value: unknown): number => Number(value);

// structure_read_contracts: reader_structure. The system contracts are in the list too.
export async function structureReadContracts(db: Queryable): Promise<Contract[]>
{
  const result = await list(db, 'structure_read_contracts', '*', []);
  return result.map(row => ({ aggregate: row.aggregate, event: row.event, version: row.version, format: row.format, schema: row.schema, idempotent: row.idempotent }));
}

// structure_read_subscriptions: reader_structure.
export async function structureReadSubscriptions(db: Queryable): Promise<SubscriptionPatterns[]>
{
  const result = await list(db, 'structure_read_subscriptions', '*', []);
  return result.map(row => ({ consumerGroupName: row.consumer_group_name, aggregatePattern: row.aggregate_pattern, eventPattern: row.event_pattern, versionPattern: row.version_pattern, recoveryMode: row.recovery_mode, recoveryLimit: row.recovery_limit }));
}

// structure_read_paces: reader_structure.
export async function structureReadPaces(db: Queryable): Promise<Pace[]>
{
  const result = await list(db, 'structure_read_paces', '*', []);
  return result.map(row => ({ consumerGroupName: row.consumer_group_name, paceEvents: row.pace_events, paceSeconds: row.pace_seconds }));
}

// structure_read_limits: reader_structure. Only the groups that have limits.
export async function structureReadLimits(db: Queryable): Promise<Limits[]>
{
  const result = await list(db, 'structure_read_limits', '*', []);
  return result.map(row => ({
    consumerGroupName: row.consumer_group_name, consumerUnconfirmed: row.limit_consumer_unconfirmed, consumerOngoing: row.limit_consumer_ongoing, consumerUnfinished: row.limit_consumer_unfinished,
    groupUnconfirmed: row.limit_group_unconfirmed, groupOngoing: row.limit_group_ongoing, groupUnfinished: row.limit_group_unfinished,
  }));
}

export interface LoginProfile
{
  login: string;
  name: string;
  title: string;
  email: string;
}

// login_profiles_save_with_retry: writer_profile.
// It saves the profile of the session user. An empty text is not set.
export function loginProfilesSaveWithRetry(db: Queryable, profile: { name: string; title: string; email: string }): Promise<string>
{
  return eventIdOf(db, 'CALL login_profiles_save_with_retry (name => $1, title => $2, email => $3, event_id => NULL)', [profile.name, profile.title, profile.email]);
}

// login_profiles_read: writer_profile.
// The profile of the session user, or null when it has not saved one.
export async function loginProfilesRead(db: Queryable): Promise<LoginProfile | null>
{
  const [row] = await list(db, 'login_profiles_read', '*', []);
  return row ? { login: row.login, name: row.name, title: row.title, email: row.email } : null;
}

export interface SystemSetting
{
  setting: string;
  value: unknown;
}

// system_settings_change_with_retry: writer_setting.
// It changes one setting of the database (RFC 0058). make config gives the event and the body
// from config.schema.json, and the contract of the event checks the body.
export function systemSettingsChangeWithRetry(db: Queryable, change: { event: string; eventBody: unknown }): Promise<string>
{
  return eventIdOf(db, 'CALL system_settings_change_with_retry (event => $1, event_body => $2::JSONB, event_id => NULL)', [change.event, JSON.stringify(change.eventBody)]);
}

// system_settings_read: writer_setting.
// The value of each setting that the database holds, in key order.
export async function systemSettingsRead(db: Queryable): Promise<SystemSetting[]>
{
  const result = await list(db, 'system_settings_read', '*', []);
  return result.map(row => ({ setting: row.setting, value: row.value }));
}

// consumer_queue_read_consumers: reader_consumer_queue. Only the online consumers.
export async function consumerQueueReadConsumers(db: Queryable, filter: { groupFilter?: string; rowLimit?: number } = {}): Promise<OnlineConsumer[]>
{
  const result = await list(db, 'consumer_queue_read_consumers', '*', [['group_filter', filter.groupFilter], ['row_limit', filter.rowLimit]]);
  return result.map(row => ({ consumerGroupName: row.consumer_group_name, consumerId: row.consumer_id, consumerOnline: row.consumer_online, pgSessionUser: row.pg_session_user }));
}

// aggregate_read_roots: reader_aggregate. By default the first 25 roots, in root order.
export async function aggregateReadRoots(db: Queryable, filter: RootFilter): Promise<Root[]>
{
  const result = await list(db, 'aggregate_read_roots', '*', [['aggregate', filter.aggregate], ['after_root', filter.afterRoot], ['descending', filter.descending], ['row_limit', filter.rowLimit]]);
  return result.map(row => ({ root: row.root, lastEvent: row.last_event, created: row.created, updated: row.updated }));
}

// aggregate_read_events: reader_aggregate. The events of one root, oldest first.
export async function aggregateReadEvents(db: Queryable, filter: { aggregate: string; root: string; rowLimit?: number }): Promise<TimelineEvent[]>
{
  const result = await list(db, 'aggregate_read_events', '*', [['aggregate', filter.aggregate], ['root', filter.root], ['row_limit', filter.rowLimit]]);
  return result.map(row => ({ eventId: row.event_id, event: row.event, version: row.version, eventBody: row.event_body, recorded: row.recorded, deadLettered: row.dead_lettered }));
}

// statistics_read_events: reader_statistics. The domain aggregates only, 14 days by default.
export async function statisticsReadEvents(db: Queryable, days?: number): Promise<DailyEvents[]>
{
  const result = await list(db, 'statistics_read_events', 'day::TEXT AS day, aggregate, events, events_one_group, events_many_groups', [['days', days]]);
  return result.map(row => ({ day: row.day, aggregate: row.aggregate, events: count(row.events), eventsOneGroup: count(row.events_one_group), eventsManyGroups: count(row.events_many_groups) }));
}

// statistics_read_dead_letters: reader_statistics. 7 days by default.
export async function statisticsReadDeadLetters(db: Queryable, days?: number): Promise<DeadLetterCount[]>
{
  const result = await list(db, 'statistics_read_dead_letters', '*', [['days', days]]);
  return result.map(row => ({ aggregate: row.aggregate, deadLetters: count(row.dead_letters), formerDeadLetters: count(row.former_dead_letters) }));
}

// statistics_read_assignment: reader_statistics. The slowest first, 7 days by default.
export async function statisticsReadAssignment(db: Queryable, days?: number): Promise<AssignmentTime[]>
{
  const result = await list(db, 'statistics_read_assignment', '*', [['days', days]]);
  return result.map(row => ({
    aggregate: row.aggregate, event: row.event, consumerGroupName: row.consumer_group_name,
    p50Milliseconds: row.p50_ms, p95Milliseconds: row.p95_ms, dailyP95Milliseconds: row.daily_p95_ms,
  }));
}

// statistics_read_paces: reader_statistics. 7 days by default.
export async function statisticsReadPaces(db: Queryable, days?: number): Promise<PaceUse[]>
{
  const result = await list(db, 'statistics_read_paces', '*', [['days', days]]);
  return result.map(row => ({ consumerGroupName: row.consumer_group_name, paceEvents: row.pace_events, paceSeconds: row.pace_seconds, peakEvents: count(row.peak_events) }));
}

// statistics_read_log_growth: reader_statistics. 8 weeks by default.
export async function statisticsReadLogGrowth(db: Queryable, weeks?: number): Promise<WeeklyGrowth[]>
{
  const result = await list(db, 'statistics_read_log_growth', 'week::TEXT AS week, events, bytes', [['weeks', weeks]]);
  return result.map(row => ({ week: row.week, events: count(row.events), bytes: count(row.bytes) }));
}
