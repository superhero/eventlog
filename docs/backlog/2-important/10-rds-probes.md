As an operator, I want the group locks and the monitor rights checked on Amazon RDS, so
that the system works on RDS as on the local database (ADR A02).

Now the local database has 0.5 CPU and cannot measure the group locks. The right
`pg_read_all_stats` of the main user is checked from documents only, not on a live
instance. The keepalive defaults of RFC 0028 are not checked in a client session on RDS.
The setup revokes `USAGE` on the language plv8 from `PUBLIC` (RFC 0059). On RDS it can have
no effect, and then the setup stops.

- **Source:**
  - [RFC 0019](../../canon/rfc/0019-event-sourced-projections.md)
  - [RFC 0024](../../canon/rfc/0024-consumers-online-after-a-restart.md)
  - [RFC 0028](../../canon/rfc/0028-clients-on-failed-hosts.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
  - [RFC 0041](../../canon/rfc/0041-failures-in-the-server-log.md), "RDS check (not done)"
  - [RFC 0049](../../canon/rfc/0049-owner-without-cluster-rights.md), "Not done" and "RDS
    documentation"
  - [RFC 0059](../../canon/rfc/0059-make-target-tests.md), "Crash by a client login"
  - [RFC 0068](../../canon/rfc/0068-plv8-threads-and-memory-for-each-connection.md), "Not
    measured"
- **Blocks:**
  - `pg-cron-without-reload`
- **Next step:** Get an Amazon RDS instance with more CPU than the load uses.
- **Done when:** RFC 0036 (OL8) records the lock waits of one shared group and of distinct
  groups on RDS, RFC 0024 records the grant of `pg_read_all_stats` on a live instance, and
  RFC 0028 records the keepalive values of a client session on RDS, and RFC 0059 records
  that the setup on RDS revokes `USAGE` on plv8 from `PUBLIC`. RFC 0049 records that the
  main user passes the check in `sql/1-activity.sql`, the value of
  `SHOW cron.use_background_workers`, and the value of `createrole_self_grant`.
- **Estimate:** 2 days and 1.5 hours.
  - 4 hours: set up the RDS instance and the setup of the log.
  - 6 hours: run the group lock workloads at 1, 2 and 4 writers.
  - 1.5 hours: check the grant of `pg_read_all_stats`.
  - 30 minutes: `SHOW` each keepalive value in a client session.
  - 30 minutes: the checks of RFC 0049.
  - 1 hour: the setup with the `REVOKE` on plv8, and the writer `DO` block of RFC 0059.
  - 4 hours: record the results in RFC 0019, RFC 0024, RFC 0028, RFC 0036 and RFC 0049.
- **Approval:** needed, because an RDS instance costs money.

For RFC 0068, also record the task total of the instance (Enhanced Monitoring) before and after
N connections that wrote an event, and `SHOW plv8.execution_timeout` after a plv8 call.
