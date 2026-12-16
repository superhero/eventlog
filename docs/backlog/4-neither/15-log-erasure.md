As an operator, I want to know how the log erases personal data, so that the system can follow
the GDPR.

Now the log keeps each save of a profile, also an email. A later save with empty texts hides
the email but does not remove it from the log. RFC 0051 says that erasure is a later, separate
capability of the log.

- **Source:** [RFC 0051](../../canon/rfc/0051-admin-portal.md), "Profile history"
- **Next step:** Write the options for erasure in an RFC.
- **Done when:** an RFC records the decision of the developer.
- **Estimate:**
  - Process time: about 3 minutes.
    - `make lint`: about 145 s (RFC 0064), 1 run.
  - AI work: 60k to 120k tokens.
