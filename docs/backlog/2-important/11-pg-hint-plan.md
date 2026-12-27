As the developer of this project, I want to know if `pg_hint_plan` can name the plan of a
query, so that a query shows its intent without the query shape of RFC 0033.

Now the six questions of RFC 0040 have an answer from runs, and nothing is measured. The extension
is unfit in its present form: when it is only loaded, a hint comment of a caller changes the plans
inside the entry points (ADR C02). In 1.8.0, the version of RDS for PostgreSQL 18.6, a login with no
rights can also stop the server.

- **Source:**
  - [RFC 0040](../../canon/rfc/0040-query-hints.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** The developer decides: reject the extension, wait for an upstream version without
  the faults, or continue. The proposal is to stop before the measurements.
- **Done when:** the developer accepts or rejects the extension, and RFC 0040 records it. The
  measurements of RFC 0040 are necessary only to accept it.
- **Estimate:**
  - To reject: one change of the RFC, and `make check` one time.
  - To continue: the benchmark step `hint-cost`, which does not exist, then 2 runs of 25 to 40
    minutes each (calculated, without the seed), with a timeout of 90 minutes.
