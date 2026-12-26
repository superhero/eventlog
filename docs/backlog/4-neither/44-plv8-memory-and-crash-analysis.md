As the developer of this project, I want to understand the plv8 memory growth and the stop after
`plv8_reset ()`, so that I can decide whether to report them to the plv8 project.

Now two findings have no full analysis. A session keeps about 32 bytes for each plv8 call, and
the higher value of a consumer has no known cause. `plv8_reset ()` as the owner can stop the
server with signal 11, tested only with plv8 3.2.4.

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Memory of a real session"
- **Approval:** the developer must understand the findings and approve the text before a report
  on the plv8 GitHub. No approval now.
- **Next step:** When the developer brings this up, repeat both findings on plv8 3.2.5 with the
  smallest SQL that shows them, and explain the causes to the developer.
- **Done when:** RFC 0072 has the result of both findings on 3.2.5 and the decision of the
  developer: a report, with its link, or no report.
- **Estimate:**
  - Process time: unknown. The smallest SQL does not exist yet.
    - `make lint`: about 145 s (RFC 0064), 1 run.
  - AI work: 60k to 150k tokens.

The `Changes` file of 3.2.5 names a fix for a crash after `plv8_reset ()` (plv8 issue 606, RFC
0059). It can be the same crash, so 3.2.5 can have the fix already.
