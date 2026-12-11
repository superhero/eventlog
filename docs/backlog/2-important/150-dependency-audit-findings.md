As the developer of this project, I want each finding of `make depend-audit` to have a
decision, so that no known vulnerability stays in the tree without a reason.

Now `make depend-audit` reports 19 findings (2026-12-10): 1 critical in `cross-spawn`, 1 high
in `vite` 8.3.2, and moderate or low findings in `glob`, `minimatch`, `uuid` and `katex`. All
are in build or QA tools. `vite` 8.4.0 and later fix the high finding. `katex` comes with
`markdownlint-cli2` (RFC 0060). RFC 0025 records only the audit of 2026-11-18.

- **Source:**
  - [RFC 0025](../../canon/rfc/0025-dependencies.md)
  - [SOP 0012](../../canon/sop/0012-managing-a-dependency.md)
- **Next step:** Run `make depend-audit`, and record each finding in RFC 0025 with a
  decision: update, wait for upstream, or replace (SOP 0012).
- **Done when:** `make depend-audit` reports no critical finding, and RFC 0025 records a
  decision for each other finding.
- **Estimate:** 4 hours.
  - 1 hour: run the audit, and find the package that brings in each finding.
  - 1 hour: look for upstream releases that fix the findings.
  - 1.5 hours: update each pin that has a fix, with a clean install and `make check`
    (SOP 0012).
  - 30 minutes: record the decisions in RFC 0025.

In `package-lock.json`, `eslint` and `foreground-child` bring in `cross-spawn` 7.0.6, and
`@cucumber/messages` brings in `uuid` 11.0.5. All four are dev dependencies. In the audit of
2026-11-18, npm's fix downgraded testcontainers and the ESLint plugin to older major
versions.
