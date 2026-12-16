# RFC 0006: Failure reporting and retries

2026-11-09 to 2026-11-23 · Developer and Claude Code · Outcome: ADR A07 (superseded by RFC 0041),
B03. Kept connection: not done

- **Finding:** wrappers return failures instead of raising, so transient errors (40P01,
  40001, 55P03) never reach retry logic. `failure_raise` is used only by a test.
- **Developer:** failures must be logged and then raised as normal. Retries and lock waits
  belong in the write path, not in clients. Asked whether not raising is a bug.
- **Reviewer:** not a bug. The record is written in the caller's transaction, and raising
  discards it. An earlier design committed the record and re-raised, which only worked for
  autocommit calls.
- **Options:**
  - retry deadlocks inside the procedure (READ COMMITTED only; serialization failures
    need a new transaction);
  - write the record through an autonomous `dblink` connection, then raise;
  - log to the server log only;
  - re-raise transient error classes.
- **Outcome:** recorded and reported, never hidden (ADR B03). Option open; decide with
  ADR B01. Remove `failure_raise` if it stays unused.

## Decision (developer, 2026-11-12)

Option: write the record through `dblink`, then raise (ADR A07).

## Implementation (2026-11-12)

- `failure_record_and_raise` writes the record over the `failure_recorder_loopback`
  server as the login `failure_recorder`, then raises the original error. The hint gains
  `Failure recorded as <failure_id>.` The record keeps the caller's login.
- `failure_recorder` has a random password, kept only in the owner's user mapping. It can
  only execute `failure_insert`. Its connection limit is 8, which bounds a storm of
  failures. If the record cannot be written, a warning says why and the original error is
  still raised.
- The wrappers retry a deadlock or lock timeout up to three attempts, with a pause of 20
  and 30 ms. A serialization failure is raised at once, because it needs a new
  transaction. The `error` output parameter is removed.
- Deployment check: on RDS, the server's `host` must reach the instance itself. Initial
  value: `127.0.0.1`. Change it with `ALTER SERVER failure_recorder_loopback OPTIONS (SET
  host '<endpoint>')`.
- RDS check from documents and reports (developer and Claude Code, 2026-11-18), not from a
  live instance:
  - RDS for PostgreSQL 18 supports `dblink` 1.2.
  - `127.0.0.1`, not `localhost`: hosted PostgreSQL documents report that `localhost` can
    fail where it resolves to IPv6. No AWS document covers a loopback.
  - A non-superuser `dblink` connection needs a password. The user mapping has one.
  - `rds.force_ssl` is on by default from version 15. libpq's default `sslmode=prefer`
    tries TLS first, so the loopback is encrypted and accepted.
- **Developer:** support and test both TLS modes locally. RDS is important, but not the
  only target.
- `qa/failure-loopback-ssl.js` records a failure with TLS off, then with TLS on and a
  `pg_hba.conf` rule that rejects the loopback without TLS. The server options set no
  `sslmode`, so both work.
  - The failure path is tested locally. A live RDS test is not planned: it would test the
    deployment in general, not this detail.
- Measured (`make bench PROFILE=capacity`, `b03-raise-and-record.json` against
  `c02-search-path.json`, database limited to 0.5 CPU):
  - success path: throughput ratio median 1.00. One workload, shared-subject appends at
    4 writers, gave 0.78, with a 32 percent spread between repetitions. It needs a repeat
    run before it is called a cost.
  - failure path (new workload `append-failing`): 156 recorded failures per second with 1
    writer, 124 with 2 and 83 with 4. Latency p50 2.2 ms and p95 57 ms with 1 writer. A
    successful append reaches about 3800 per second.
  - pg_stat_statements: about 5.6 ms of server time for each failure, almost all in
    opening the `dblink` connection.
  - Possible improvement, not done: keep one named `dblink` connection open in each
    writer session. Recording would then cost about one statement, but each writer
    session would hold a second connection. See "Kept connection" below.

## Kept connection (developer, 2026-11-23)

Not done:

- Each writer session would keep a second connection after its first failure.
- Each kept connection takes one of the 8 slots of `failure_recorder`. The limit of 8 still
  holds, but kept connections use up the slots, so later failure records are lost.
- A broken kept connection needs a reconnect.
- The gain is on the failure path only.

Superseded by RFC 0041 (2026-11-28): the server log is the record, so no failure table
and no `dblink` connection remain.
