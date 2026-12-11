As an operator, I want the group locks and the monitor rights checked on Amazon RDS, so
that the system works on RDS as on the local database (ADR A02).

Now the local database has 0.5 CPU and cannot measure the group locks. The right
`pg_read_all_stats` of the main user is checked from documents only, not on a live
instance. The keepalive defaults of RFC 0028 are not checked in a client session on RDS.

- **Source:**
  - [RFC 0019](../../canon/rfc/0019-event-sourced-projections.md)
  - [RFC 0024](../../canon/rfc/0024-consumers-online-after-a-restart.md)
  - [RFC 0028](../../canon/rfc/0028-clients-on-failed-hosts.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** Get an Amazon RDS instance with more CPU than the load uses.
- **Done when:** RFC 0036 (OL8) records the lock waits of one shared group and of distinct
  groups on RDS, RFC 0024 records the grant of `pg_read_all_stats` on a live instance, and
  RFC 0028 records the keepalive values of a client session on RDS.
- **Estimate:** 2 days.
  - 4 hours: set up the RDS instance and the setup of the log.
  - 6 hours: run the group lock workloads at 1, 2 and 4 writers.
  - 1.5 hours: check the grant of `pg_read_all_stats`.
  - 30 minutes: `SHOW` each keepalive value in a client session.
  - 4 hours: record the results in RFC 0019, RFC 0024, RFC 0028 and RFC 0036.
- **Approval:** needed, because an RDS instance costs money.
