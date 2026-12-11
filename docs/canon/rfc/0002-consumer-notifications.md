# RFC 0002: Consumer notifications

2026-11-09 to 2026-11-10 · Developer and Claude Code · Outcome: ADR E03

- **Finding:** PostgreSQL serializes the commits of all notifying transactions to keep its
  shared queue in commit order. The payload lacks the group name, and identical
  notifications coalesce, so a consumer in several groups cannot tell which queue row
  is meant.
- **Proposal:** notifications as a wake-up only, or a separate notifier process.
- **Developer:** NOTIFY is core to the model being proven. Consumers are expected online;
  offline is exceptional and covered by healing (RFC 0001). A consumer must never get the
  same event twice.
- **Outcome:** one notification per consumer per event, listing all its groups, as a
  seventh element kept in every size fallback (ADR E03). The wake-up model is a benchmark
  comparison. Dropped 2026-11-29: the comparison never ran, and ADR E03 no longer names
  it.
