As a developer who uses the system, I want the handbook to cover the SDK and the guides to
cover the schedules, so that the manual shows each use case.

Now RFC 0045 has two open decisions: if pacing and schedules (RFC 0035) need a guide, and how
the handbook covers the TypeScript SDK. The code of the guide "Prevent a second side effect"
passed the type check, but it did not run against a database. The code of the saga guide ran
(RFC 0045, "Saga transaction").

- **Source:** [RFC 0045](../../canon/rfc/0045-structure-of-the-documentation.md), "Open" and
  the saga guide
- **Next step:** Ask the developer for the two decisions.
- **Done when:** RFC 0045 records both decisions, and each accepted part is written. The code
  of the two guides runs against a database, or RFC 0045 records why not.
- **Estimate:**
  - Process time: about 10 minutes.
    - `make lint`: about 145 s (RFC 0064), 3 runs.
  - AI work: 100k to 250k tokens, with a guide and the SDK text.
