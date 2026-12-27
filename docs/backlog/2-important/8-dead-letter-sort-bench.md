As an administrator, I want to sort the dead letters by each column without a slow read, and
see the handled dead letters of all groups in the order of their time, so that the list stays
usable when the handled dead letters grow.

Now the history of all groups, and the sort by aggregate and group, are built (RFC 0053). A sort by
`root` or `event` takes about 2 s when 50,000 dead letters are open, because it reads the log for each.

- **Source:** [RFC 0053](../../canon/rfc/0053-sortable-dead-letter-list.md), "Benchmark plan
  of stage 1"; [issue #29](https://github.com/superhero/eventlog/issues/29)
- **Next step:** The developer decides if the open list keeps the sort by root and event as it is
  (recommended), or gets a projection (RFC 0053, "Stage 3: root and event").
- **Done when:** open item 4 of RFC 0053 has its decision.
- **Started:** 2026-12-26
- **Estimate:** none for the recommendation. The projection has no estimate yet.
