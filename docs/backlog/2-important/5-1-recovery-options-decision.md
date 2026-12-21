As the developer of a consumer, I want options B, F and H of RFC 0057 decided, so that only
the tools with a need get built.

Now the chaos test shows a need for a time limit of `stop()` (S2), and for an entry point that
gives confirmed work back only for a consumer that confirms ahead (S5). It shows no need for
option B by its rule (S3), and none for option H (S6).

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), "Graceful
  stop, hung consumer, long side effect and restart"
- **Next step:** The developer decides questions 10 to 12 of RFC 0057.
- **Done when:** RFC 0057 records the decision for B, F and H, and each accepted option is
  built or has a subtask.
- **Estimate:**
  - Process time: about 3 minutes.
    - `make lint`: about 165 s (RFC 0064), 1 run.
  - AI work: 60k to 120k tokens.
