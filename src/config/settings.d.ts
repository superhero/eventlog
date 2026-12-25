import type { ConnectionOptions } from 'node:tls';

// The types of settings.js, for the TypeScript of the admin portal and of the tests (RFC 0058).

export type SettingValue = string | number | boolean | null;

// The object of a key: when its value is resolved.
export type SettingObject = 'build' | 'runtime';

export type SettingKind = 'CALL' | 'RUN' | 'SCHEDULE' | 'SERVER' | 'DATABASE' | 'PROCESS';

export interface SettingSpec
{
  description: string;
  type?: string | string[];
  enum?: SettingValue[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  pattern?: string;
  // Only a runtime key has a kind.
  'x-kind'?: SettingKind;
  'x-secret'?: boolean;
  'x-job'?: string;
  'x-parameter'?: string;
  'x-local-default'?: SettingValue;
}

export interface SettingKey
{
  key: string;
  object: SettingObject;
  section: string;
  name: string;
  spec: SettingSpec;
}

export interface LoadedSettings
{
  values: Record<string, SettingValue>;
  sources: Record<string, string>;
  file: string | null;
}

export const schema: unknown;
export const defaults: Record<SettingObject, Record<string, Record<string, SettingValue>>>;
export const settingObjects: SettingObject[];
export const kinds: SettingKind[];
export const eventKinds: SettingKind[];
export const envPattern: RegExp;
export const defaultsEnv: string;
export function settingKeys(source?: unknown): SettingKey[];
export function variableName(key: string): string;
export function eventName(key: string): string;
export function valueTypes(spec: SettingSpec): string[];
export function convertText(key: string, spec: SettingSpec, text: string): SettingValue;
export function settingProblem(key: string, spec: SettingSpec, value: SettingValue): string | null;
export function valueProblem(key: string, spec: SettingSpec, value: SettingValue): string | null;
export function parseIni(text: string, file?: string): Record<string, unknown>;
export function findConfigFile(env: string, root?: string): string | null;
export function defaultValue(entry: { object: SettingObject; section: string; name: string; spec: SettingSpec }, named: string): SettingValue;
export function loadSettings(options?: {
  env?: string;
  environment?: Record<string, string | undefined>;
  root?: string;
  select?: (entry: { key: string; object: SettingObject; spec: SettingSpec }) => boolean;
}): LoadedSettings;
export function settingContract(key: string, spec: SettingSpec): object;
export function settingBody(key: string, spec: SettingSpec, value: SettingValue): object;
export function sslOptions(mode: SettingValue, rootcert: SettingValue): ConnectionOptions | false;
export function urlTarget(url: string): { host: string; port: number; database: string };
export function connectionOptions(values: Record<string, SettingValue>): Record<string, unknown>;
export function reportParameters(parameters: { database: string; settings: Map<string, string> }, values: Record<string, SettingValue>): string[];
