import { readFileSync } from 'node:fs';
const dockerfile = readFileSync('Dockerfile', 'utf8');
const versions = [...dockerfile.matchAll(/^FROM postgres:(\d+\.\d+)-/gm)].map(match => match[1]);
if (!versions.length || new Set(versions).size !== 1) throw new Error('Dockerfile:1: expected one consistent pinned PostgreSQL version');
export const postgresVersion = versions[0];
export const plv8Version = dockerfile.match(/--branch v(\d+\.\d+\.\d+)/)?.[1];
if (!plv8Version) throw new Error('Dockerfile:1: PLV8 version pin missing');
export const pgCronVersion = dockerfile.match(/--branch v(\d+\.\d+\.\d+) --depth 1 https:\/\/github\.com\/citusdata\/pg_cron/)?.[1];
if (!pgCronVersion) throw new Error('Dockerfile: pg_cron version pin missing');
// RDS for PostgreSQL 18.6 has ltree 1.3 (ADR A11).
export const ltreeVersion = '1.3';
