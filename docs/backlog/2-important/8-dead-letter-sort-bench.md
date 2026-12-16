As an administrator, I want to sort the dead letters by each column without a slow read,
so that the list stays usable when the handled dead letters grow.

Now RFC 0053 has the read time of each sort column. On the handled list, only the default
column with a group filter is below the upper limit. The developer did not decide open items
1, 3 and 4.

- **Source:** [RFC 0053](../../canon/rfc/0053-sortable-dead-letter-list.md)
- **Next step:** The developer decides open items 1, 3 and 4 of RFC 0053.
- **Done when:** RFC 0053 has the read time of each sort column with many open and many
  handled dead letters, and the developer decides open items 1, 3 and 4.
- **Estimate:** 1 hour.
  - 1 hour: record the decisions in RFC 0053, and add a backlog item for each change.
