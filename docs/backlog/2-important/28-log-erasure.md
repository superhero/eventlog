As an operator, I want to know how the log erases personal data, so that the system can follow
the GDPR.

Now the log keeps each save of a profile, also an email. A later save with empty texts hides
the email but does not remove it from the log. RFC 0067 compares five options, and recommends
an erasure event with redaction. The developer has not decided.

- **Source:** [RFC 0067](../../canon/rfc/0067-personal-data-erasure.md),
  [RFC 0051](../../canon/rfc/0051-admin-portal.md), "Profile history"
- **Next step:** The developer decides questions 1 to 7 of RFC 0067.
- **Done when:** an RFC records the decision of the developer.
- **Estimate:**
  - Process time: about 3 minutes.
    - `make lint`: about 145 s (RFC 0064), 1 run.
  - AI work: 60k to 120k tokens.
