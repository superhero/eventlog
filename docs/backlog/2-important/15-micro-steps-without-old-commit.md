As the developer of this project, I want each `make bench-micro` step to run on the new
repository, so that a full micro run ends with a report.

Now the steps `recovery`, `recovery-notify`, `recovery-parts` and `idempotent` read the
reference code with `git show 45c8ffe:...`. The history with that commit is gone since the
new repository (2026-12-10), so these steps fail, and a run without `STEP` fails too.

- **Source:** `qa/microbench.js`, `recoveryBase` and `idempotentBase`.
- **Next step:** Decide for each step: keep the reference code in a file, or remove the step.
- **Done when:** `make bench-micro STEP=recovery,recovery-notify,recovery-parts,idempotent`
  ends with a report, or the steps are removed, with the reason in RFC 0057.
- **Estimate:** 4 hours.
  - 1 hour: find the reference code of each step in the RFCs and the lineage.
  - 2 hours: change the steps, and run them.
  - 1 hour: record the result in RFC 0057 and SOP 0006.
