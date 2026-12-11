# RFC 0001: Assigning consumers at publish time

2026-11-09 · Developer and Claude Code · Outcome: ADR E02

- **Finding:** assignment aggregates the group's whole queue history on every publish,
  holds a group lock until commit, never recovers work for offline consumers, and can
  deadlock across streams.
- **Proposal:** consumers claim work (`FOR UPDATE SKIP LOCKED` with a lease).
- **Developer:** push assignment is intended; pulling adds less controlled queries. Bound
  history with indexes and partitioning or removing finished rows. Heal dead letters with
  a scheduled job. The queue becomes a projection of the stream.
- **Outcome:** push stays (ADR E02). Open: how history is bounded, and the healing job
  (pg_cron is available on RDS).
