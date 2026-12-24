As the developer of this project, I want the event ID as a `NUMERIC` with integers from a
sequence, and the time in `recorded_at`, so that the event order does not depend on the server
clock, and a correction can later get an exact position.

Now the event ID is a UUIDv7. The developer chose the `NUMERIC` key on 2026-12-21 (issue #28).
The build is on the branch `rfc0056-numeric-key`. Step 3 ran on 2026-12-22 (RFC 0056, "Results
of step 3 (2026-12-22)").

- **Source:** [RFC 0056](../../canon/rfc/0056-sequential-event-id.md), "Corrections (issue
  #28)" and "Decision"
- **Blocks:**
  - `event-correction`
  - `notification-channel-token`
- **Approval:** the build, by the developer in the session of 2026-12-22: "yes ofc you have
  my confirmation". The developer gave no answer to questions 1 to 6, so the build uses
  integers only (question 0, option b). Corrections stay in `event-correction`.
- **Started:** 2026-12-22
- **Next step:** The developer reviews the results of step 3 of RFC 0056, before the merge.
- **Done when:**
  - `make check` passes with the `NUMERIC` key: integers from a sequence with a cache of 1,
    made after the lock, and `recorded_at`.
  - Each event ID has one canonical text form, and no payload has an event ID as a JSON
    number.
  - RFC 0056 records step 3 and `statistics_read_assignment` at 1 million events, the
    `NUMERIC` key against now, with the values and the ratios. The developer approves the
    merge.
  - ADR B02, ADR B05, SOP 0002, RFC 0055, the ubiquitous language and the handbook agree with
    the key.
- **Estimate:**
  - Process time: about 70 minutes, and the runs of step 3.
    - `make check`: about 10 minutes (RFC 0064), 6 runs.
    - `make format`: 71 s, and `make lint`: 145 s (RFC 0064), 2 runs each.
    - `make bench PROFILE=capacity`: 43 minutes on sds-01 with the seeds present, 62 minutes
      when it builds them (RFC 0061, "Capacity reference R"), at most 120 minutes for each run.
  - AI work: 2M to 4M tokens. The build changes about 90 lineage files and about 80 other
    files. One feature used 760k tokens (RFC 0057).

| Resource | Configured limit | Expected peak  | Observed use                                                                                      |
| -------- | ---------------- | -------------- | ------------------------------------------------------------------------------------------------- |
| CPU      | `5,13`, no quota | 2 logical CPUs | 2 logical CPUs                                                                                    |
| RAM      | 1 GiB            | 1 GiB          | 1 GiB, at the limit in each run                                                                   |
| Storage  | none             | unknown        | unknown                                                                                           |
| Time     | 7200 s each run  | unknown        | 650 to 807 s for a pair run, 3,708 s for the full profile, 142 to 399 s for a test run (receipts) |
| I/O      | none             | unknown        | unknown                                                                                           |

Step 3 ran on the CPUs 5,13, beside runs of other items (RFC 0056, "Deviations from the
method").

The build is one change on a build branch, because `make check` passes only when all layers
change. It is larger than one cycle of SOP 0020. The order: `sql/` and the lineage, pgTAP and
QA, the SDK, the portal and the schemas, the documents, then step 3. The notification channel
`consumer_` with a consumer ID is easy to find with a sequence (RFC 0056, "Risks of the key,
also with no correction"). `notification-channel-token` changes it.

A git worktree for the build branch takes the mode of the umask: with 077, `sql/` is mode 700,
`build/init` copies it, and the server in the container of `make up` cannot read its init
files (exit 2). Fix: `chmod go+rX` on the worktree directories before the make targets.
