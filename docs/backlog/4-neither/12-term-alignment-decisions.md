As a reader, I want the code and the documents to use the terms of the ubiquitous language, so
that one concept has one name.

Now some names are different from the terms. The subject `derived behavior` holds the
structure events. The code names `schedule_next_due_at`, `log_insert_and_queue`,
`pace_events` and the SDK types are not decided. The handbook, the SDK and the portal use
"event database" until the developer decides between "log database" and "event database".

- **Source:** [RFC 0043](../../canon/rfc/0043-ubiquitous-language-format.md), "Open";
  [RFC 0048](../../canon/rfc/0048-terms-in-context.md), "Open"; SOP 0014
- **Next step:** List each name with its term, and ask the developer for each.
- **Done when:** RFC 0043 and RFC 0048 record a decision for each name and for the database
  term, and each rename is in one commit for the code and the documents (SOP 0014, rule 6).
- **Estimate:**
  - Process time: about 10 minutes for each rename of code.
    - `make check`: about 10 minutes (RFC 0064), 1 run for each rename.
  - AI work: 40k to 80k tokens for the decisions, and 60k to 150k tokens for each rename.
