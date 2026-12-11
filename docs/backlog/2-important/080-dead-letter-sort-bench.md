As an administrator, I want to sort the dead letters by each column without a slow read,
so that the list stays usable when the handled dead letters grow.

Now the read sorts each column other than the default in memory. The handled list only
grows, and no benchmark measured the sort.

- **Source:** [RFC 0053](../../canon/rfc/0053-sortable-dead-letter-list.md)
- **Next step:** Set the sizes and the limits of the benchmark in RFC 0053 (SOP 0006).
- **Done when:** RFC 0053 has the read time of each sort column with many open and many
  handled dead letters, and the developer decides open item 1.
- **Estimate:** 7 hours.
  - 4 hours: write a `make bench-micro` step that seeds the dead letters and reads each
    column.
  - 1 hour: run the step. One run takes 5 to 15 minutes.
  - 2 hours: record the results in RFC 0053, and give them to the developer.

Open item 1: allow only the default column for the handled list, or require the consumer
group filter for the other columns.
