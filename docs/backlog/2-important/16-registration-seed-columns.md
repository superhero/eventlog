As the developer of this project, I want the `registration` step of `make bench-micro` to end
with a report, so that RFC 0038 (audit B3) can be measured again.

Now the step stops in its seed with `column "event" specified more than once`. The table
`seed_contracts` has two columns with the name `event`: `i % 10` and `'event-' || i % 10`.
The container start and the two restarts of the server pass (2026-12-12, workstation).

- **Source:** `qa/microbench.js`, `registrationSeed`
- **Next step:** Give the number column another name, and change each statement that reads it.
- **Done when:** `make bench-micro STEP=registration` ends with a report.
- **Estimate:** 1 hour.
  - 30 minutes: change the seed, and read the statements that use it.
  - 30 minutes: run the step one time.
