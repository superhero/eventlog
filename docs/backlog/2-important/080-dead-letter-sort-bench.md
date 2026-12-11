As an administrator, I want to sort the dead letters by each column without a slow read,
so that the list stays usable when the handled dead letters grow.

Now the read sorts each column other than the default in memory. The handled list only
grows, and no benchmark measured the sort.

- **Source:** [RFC 0053](../../canon/rfc/0053-sortable-dead-letter-list.md)
- **Next step:** Run `make bench-micro STEP=dead-letter-sort` (RFC 0053, "Benchmark plan").
- **Done when:** RFC 0053 has the read time of each sort column with many open and many
  handled dead letters, and the developer decides open item 1.
- **Estimate:** 5 hours.
  - 3 hours: run the step: a proof with `SIZES=1`, then two runs. One full run takes about
    90 minutes.
  - 2 hours: record the results in RFC 0053, and give them to the developer.

Open item 1: allow only the default column for the handled list, or require the consumer
group filter for the other columns.
