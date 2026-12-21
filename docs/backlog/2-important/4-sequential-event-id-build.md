As the developer of this project, I want the event ID as a `NUMERIC` with integers from a
sequence, and the time in `recorded_at`, so that the event order does not depend on the server
clock, and a correction can later get an exact position.

Now the event ID is a UUIDv7. The developer chose the `NUMERIC` key on 2026-12-21 (issue #28).
Step 3 of RFC 0056 did not run. One read has no verdict: the statistics of assignment at 1
million events.

- **Source:** [RFC 0056](../../canon/rfc/0056-sequential-event-id.md), "Corrections (issue
  #28)" and "Decision"
- **Blocks:**
  - `event-correction`
- **Approval:** needed for the build, because it changes each table key and about 90 lineage
  files. Issue #28 names the choice of the key, not the build.
- **Next step:** The developer decides questions 0 to 6 of "Corrections (issue #28)" in RFC
  0056, and approves the build.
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
    - `make bench PROFILE=capacity`: unknown on sds-01 (item
      `capacity-and-latency-on-reserved-cpus`), at most 120 minutes for each run.
  - AI work: 2M to 4M tokens. The build changes about 90 lineage files and about 80 other
    files. One feature used 760k tokens (RFC 0057).

| Resource | Configured limit | Expected peak  | Observed use |
| -------- | ---------------- | -------------- | ------------ |
| CPU      | `4-6`, no quota  | 3 logical CPUs | unknown      |
| RAM      | 1 GiB            | 1 GiB          | unknown      |
| Storage  | none             | unknown        | unknown      |
| Time     | 7200 s each run  | unknown        | unknown      |
| I/O      | none             | unknown        | unknown      |

The CPU list `4-6` is from the NUMERIC runs of RFC 0056. The run of step 3 sets its values
before its start (SOP 0006).

The build is one change on a build branch, because `make check` passes only when all layers
change. It is larger than one cycle of SOP 0020. The order: `sql/` and the lineage, pgTAP and
QA, the SDK, the portal and the schemas, the documents, then step 3. The notification channel
`consumer_` with a consumer ID is easy to find with a sequence (RFC 0056, "Risks of the key,
also with no correction").
