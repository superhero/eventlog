// The shapes of the API answers. They follow the SDK, with each date as JSON text.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Part<T> = { data: T } | { error: string; code?: string };

export interface Contract { aggregate: string; event: string; version: string; format: string; schema: Json; idempotent: boolean }

export interface RootRow { root: string; lastEvent: string; created: string; updated: string }

export interface Roots { roots: RootRow[]; more: boolean }

export interface TimelineEvent { eventId: string; event: string; version: string; eventBody: Json; recorded: string; deadLettered: boolean }

export interface Subscription { consumerGroupName: string; aggregatePattern: string; eventPattern: string; versionPattern: string; recoveryMode: string; recoveryLimit: number }

export interface Pace { consumerGroupName: string; paceEvents: number; paceSeconds: number }

export interface Consumer { consumerGroupName: string; consumerId: string; consumerOnline: string; pgSessionUser: string }

export interface DeadLetter
{
  eventId: string;
  aggregate: string;
  root: string;
  event: string;
  recorded: string;
  consumerGroupName: string;
  consumerId: string;
  consumerAssignedQueuedEvent: string;
  consumerConfirmedQueuedEvent: string | null;
  consumerDeadLetteredQueuedEvent: string;
  consumerHandledQueuedEvent: string | null;
}

export interface LoggedEvent { eventId: string; aggregate: string; root: string; event: string; version: string; eventBody: Json }

export interface ProjectionSummary { name: string; description: string | null; bytes: number }

export interface Projection extends ProjectionSummary
{
  columns: { name: string; type: string; notNull: boolean }[];
  primaryKey: { name: string; columns: string[] } | null;
  foreignKeys: { name: string; columns: string[]; references: string }[];
  indexes: { name: string; columns: string[]; method: string; unique: boolean }[];
  constraints: { name: string; type: string; definition: string }[];
  triggers: { trigger: string; aggregate: string | null; events: string[]; actions: string[] }[];
}

export interface Login { login: string; roles: string[] }

export interface EventStatistics { day: string; aggregate: string; events: number; eventsOneGroup: number; eventsManyGroups: number }

export interface DeadLetterStatistics { aggregate: string; deadLetters: number; formerDeadLetters: number }

export interface AssignmentStatistics { aggregate: string; event: string; consumerGroupName: string; p50Milliseconds: number; p95Milliseconds: number; dailyP95Milliseconds: (number | null)[] }

export interface PaceStatistics { consumerGroupName: string; paceEvents: number; paceSeconds: number; peakEvents: number }

export interface LogGrowth { week: string; events: number; bytes: number }

export interface Overview
{
  events: Part<EventStatistics[]>;
  deadLetters: Part<DeadLetterStatistics[]>;
  assignment: Part<AssignmentStatistics[]>;
  paces: Part<PaceStatistics[]>;
  logGrowth: Part<LogGrowth[]>;
  logSize: Part<{ bytes: number }>;
  projections: Part<ProjectionSummary[]>;
}
