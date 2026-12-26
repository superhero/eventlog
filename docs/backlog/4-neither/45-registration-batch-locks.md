As an operator, I want a batch that registers many new aggregates to succeed or to fail with a
clear message, so that I do not get "out of shared memory".

Now one transaction that registers 500 new aggregates fails with the default parameters, and 450
pass. The batch limit is 1,000 (`limits.batch_items`). Each new partition holds about 12 locks until
the transaction ends. The handbook tells to use smaller batches.

- **Source:** [RFC 0074](../../canon/rfc/0074-locks-of-many-aggregates.md), "Registration in one
  transaction"
- **Next step:** Measure if a replay of the contract events in one transaction has the same limit.
  Then compare a check with a clear message, and a lower limit for a batch of contracts.
- **Done when:** a batch of 1,000 new aggregates succeeds, or fails with a message that gives the
  limit, and a test proves it.
- **Estimate:**
  - Process time: about 30 minutes.
    - `make check`: about 25 minutes (RFC 0072), 1 run.
  - AI work: 60k to 120k tokens.
