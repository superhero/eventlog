As the developer of this project, I want to know if `pg_hint_plan` can name the plan of a
query, so that a query shows its intent without the query shape of RFC 0033.

Now RFC 0040 is deferred. Its six open questions have no answer, the image does not have
the extension, and nothing is measured.

- **Source:**
  - [RFC 0040](../../canon/rfc/0040-query-hints.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** Add the extension to the image (SOP 0008), and answer open questions 1
  and 2 of RFC 0040.
- **Done when:** RFC 0040 has an answer to each open question and the results of its six
  measurements, and the developer accepts or rejects the extension.
- **Estimate:** 5 days.
  - 4 hours: add the extension, and a make target to turn it on.
  - 4 hours: answer the open questions.
  - 3 days: run the six measurements, with limits set before each run.
  - 4 hours: record the results, and write an ADR if the developer accepts it.
