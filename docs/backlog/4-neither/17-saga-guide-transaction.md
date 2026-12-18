As the developer of a consumer, I want the saga guide and SOP 0010 to agree, so that a guide
does not show what the SOP forbids.

Now the saga guide opens a transaction on the consumer client, and SOP 0010, step 5, forbids
it. A review of 2026-12-19 found no fault, because one queue sends each statement.

- **Source:** [RFC 0045](../../canon/rfc/0045-structure-of-the-documentation.md), "Saga
  transaction"
- **Next step:** The developer decides between option 1 (recommended) and option 2 of RFC
  0045, "Saga transaction".
- **Done when:** RFC 0045 records the decision, and the guide or SOP 0010 agrees with it.
- **Estimate:**
  - Process time: about 3 minutes.
    - `make lint`: about 145 s (RFC 0064), 1 run.
  - AI work: 60k to 120k tokens.
