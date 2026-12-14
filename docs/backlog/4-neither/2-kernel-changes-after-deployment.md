As an operator, I want a kernel change to reach a deployed database, so that the database
keeps its data after each change.

Now RFC 0030 is deferred until the first deployment, and its design is not accepted. No
database is deployed, so ADR A03 still applies: `sql/` and `lineage/` change in place. The
design was written before RFC 0037, and RFC 0036 has ten open findings, KC1 to KC10.

- **Source:**
  - [RFC 0030](../../canon/rfc/0030-structure-changes-after-deployment.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
  - [ADR A03](../../canon/adr/A03-portable-validation.md)
- **Next step:** Compare the facts of RFC 0030 with the current kernel.
- **Done when:** RFC 0030 matches the current kernel, RFC 0036 records a state for each of
  KC1 to KC10, and the developer accepts or rejects the design.
- **Estimate:** 3 days, without the build.
  - 1 day: revise the design against the current kernel.
  - 1 day: resolve KC1 to KC10, with a pgTAP test where a finding needs proof.
  - 4 hours: a high-effort review of the revised design, and the fixes.
  - 4 hours: record the results, and ask the developer for the decision.

This item waits for the first deployment. The build plan of RFC 0030 has nine steps.
