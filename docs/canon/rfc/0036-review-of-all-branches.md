# RFC 0036: Review of all branches

2026-11-23, updated 2026-12-11 · Developer and Claude Code · Outcome: open, `main` findings done,
items for later in "Open for later"

A code review at high effort of `main` (441ad80) and of each open branch. The review did
not verify its findings. The developer: record them now, and go through them when Docker
is available. For each finding, prove the issue with a test first, then benchmark the
solution (ADR A09).

Each finding has an ID. Mark it in the last column: proven, not an issue, fixed, or kept.

## main

| ID  | Where                                                         | Finding                                                                                                                                                             | State                                                                                                                                                           |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | `lineage/0026`                                                | A publisher can publish system events, which skips the checks of the append entry point. Fixed on `system-contracts` (RFC 0032).                                    | Fixed on `system-contracts`, merged into `main`.                                                                                                                |
| M2  | `lineage/0047`                                                | An added group is try-locked before the later listed groups are locked. Two publications can then deadlock.                                                         | Proven (deadlock 40P01) and fixed on `main`.                                                                                                                    |
| M3  | `lineage/0055`                                                | `backend_start` goes through text in the caller's DateStyle and TimeZone. An ambiguous zone abbreviation shifts it, so a live connection can look closed (ADR C02). | Not an issue on PostgreSQL 18. Fixed on `main` anyway: the start time goes through JSON (ADR C02).                                                              |
| M4  | `sql/5-procedure.sql`                                         | The validator cache key is the sanitized name. After a removal, another key can register the same name while sessions keep the old validator cached (ADR D03).      | Proven and fixed on `main`.                                                                                                                                     |
| M5  | `src/avro.js`                                                 | Union branches are keyed by `getName()`, which is undefined for unnamed types. Valid Avro JSON such as `{"d":{"bytes":"abc"}}` is rejected.                         | Proven and fixed on `main`. Named and unnamed branches.                                                                                                         |
| M6  | `lineage/0034`                                                | With many long group names, the smallest notification form is 8000 bytes or more. `pg_notify` then fails each publication to that consumer.                         | Proven and fixed on `main`: when the groups do not fit, the seventh element is null, and the consumer reads them with `consumer_queue_read_groups` (developer). |
| M7  | `lineage/0033`, `0042`, `0046`                                | The subject filter is not normalized, so `'Orders'` or `' orders '` finds nothing.                                                                                  | Proven and fixed on `main`. Also the dead-letter list, on `dead-letters`.                                                                                       |
| M8  | `sql/4-triggers.sql`                                          | The structure check accepts an event that creates nothing, if the named object already exists.                                                                      | Proven and fixed on `main`: counts before and after, a replacement must change the definition, and a routine name stays unique.                                 |
| M9  | `sql/4-triggers.sql`                                          | A `routine replaced` event only adds grants. A grantee that it leaves out keeps EXECUTE.                                                                            | Not an issue: by design, a replaced routine keeps its grants (`structure-from-events.feature`).                                                                 |
| M10 | `lineage/0025`, `0063`, `0004`, `0009`, `sql/3-functions.sql` | Some `pg_catalog` functions are not qualified (ADR C02).                                                                                                            | Fixed on `main`. No change in behavior.                                                                                                                         |

## dead-letters (RFC 0029)

| ID  | Where                | Finding                                                                                                                                                             | State                                                                                                                                                                                                                            |
| --- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DL1 | `lineage/0063`       | The dead-letter append locks other groups out of name order, so it can deadlock. The comment says that it takes no such lock.                                       | Proven by `qa/dead-letter-lock.js`, and fixed: each group dead-letters its own work, under its own lock.                                                                                                                         |
| DL2 | `lineage/0026`       | The publish entry point lacks the "event dead-lettered" guard, and the projection does not check that the connection closed. A publisher can dead-letter live work. | Proven by `system-subjects.sql`, and fixed with M1: the publish entry point rejects each system subject.                                                                                                                         |
| DL3 | `lineage/0063`       | A consumer that unregistered, then lost its connection, is never found as closed, so its confirmed work is never dead-lettered.                                     | Proven by `dead-letters.sql`, and fixed: the check also reads offline consumers that hold confirmed, unfinished work. A consumer that unregistered from all groups is found at the next assignment of such a group.              |
| DL4 | `lineage/0063`       | Under REPEATABLE READ, the scan can see a row as not finalized that a closed connection finalized, and the publication fails (ADR C02).                             | Decided: the failure is SQLSTATE 40001, and the caller retries. Nothing from the old snapshot is written. Proven by `qa/dead-letter-lock.js`, and recorded in ADR C02.                                                           |
| DL5 | `lineage/0063`       | The scan filters on `consumer_id` alone. No index starts with it, so a closure reads all ongoing rows while it holds the group lock.                                | Fixed: each lookup starts with the group, and the holders are read with a skip scan of the ongoing index.                                                                                                                        |
| DL6 | `qa/capacity.js`     | The seed sets dead-letter times before the closure time. The projection writes them after.                                                                          | Proven by a new capacity assertion, and fixed.                                                                                                                                                                                   |
| DL7 | `qa/replay-order.js` | The rule matches the confirmation without the group, so a confirmation in another group satisfies it.                                                               | Fixed. The rule is stricter, so no QA history failed it before.                                                                                                                                                                  |
| DL8 | `lineage/0073`       | The list repeats the filter and row-limit code of the other three lists.                                                                                            | Fixed: the four lists get their filters, order and source from `consumer_queue_list_filters` (`lineage/0113`, number of 2026-11-29). The query text and the plans do not change (RFC 0033). Each list keeps its row-limit check. |

## system-contracts (RFC 0032)

| ID  | Where                               | Finding                                                                                                   | State                                                                                                                                                                    |
| --- | ----------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SC1 | branch                              | Committed without `make check`.                                                                           | Fixed: `make check` passes on the branch.                                                                                                                                |
| SC2 | `lineage/0026`                      | The hint sends the caller to the append entry point, which also rejects most system events.               | Fixed: the hint says to publish only the events of the caller's own subjects.                                                                                            |
| SC3 | commit                              | It removes a behavior of a public interface without `!` or `BREAKING CHANGE:` (SOP 0005).                 | Fixed: the commit is `fix(access)!`, with a `BREAKING CHANGE:` footer.                                                                                                   |
| SC4 | `tests/pgtap/system-aggregates.sql` | The test "the system contract is unchanged" cannot fail on its own.                                       | Proven and fixed: the test first asserts that no event uses the contract.                                                                                                |
| SC5 | `tests/access-control.feature`      | The tests run as the owner, not as a writer or a publisher. The failure record is not checked.            | Proven and fixed: the calls run as a writer and a publisher, and the failure record is checked.                                                                          |
| SC6 | SOP 0003, SOP 0009                  | They do not say that system contracts and publications of system events are rejected.                     | Fixed: SOP 0003 and SOP 0009 refer to `event_subject_is_system`.                                                                                                         |
| SC7 | `sql/5-procedure.sql`               | The system-subject rules are spread over the entry points. One shared check would keep them in one place. | Kept: each rule stays inline in its entry point, so a write calls no other routine. A shared routine was tried, and the review found the extra call and a flag argument. |
| SC8 | RFC 0032                            | It cites RFC 0030, which is not on `main`.                                                                | Fixed: RFC 0032 cites ADR A03.                                                                                                                                           |

## body-limit (RFC 0034)

| ID   | Where                                 | Finding                                                                                                          | State                                                                                     |
| ---- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| BL1  | `sql/5-procedure.sql`                 | An oversized body that fails an earlier check, for example a role check, is still stored in the failure record.  | Proven and fixed: the failure path leaves out any body over the limit.                    |
| BL2  | RFC 0034                              | A replay inserts into `event_streams` directly, so it does not apply the limit, which the RFC claims.            | Fixed in RFC 0034: a replay does not check stored events again.                           |
| BL3  | `sql/5-procedure.sql`                 | `pg_column_size` gives the compressed size of a compressed or TOASTed value. A large compressible body can pass. | Proven and fixed: a compressed body is expanded before it is measured.                    |
| BL4  | `sql/5-procedure.sql`, `lineage/0026` | SQLSTATE 54000 also has other causes, which then lose their body in the failure record.                          | Fixed: the rule uses the size, not the SQLSTATE.                                          |
| BL5  | `sql/5-procedure.sql`                 | The limit applies to structure events too. A low limit can block the event that raises it again.                 | Proven and fixed: structure events are not limited.                                       |
| BL6  | `sql/5-procedure.sql`, `lineage/0026` | The rule that leaves out the body is in two places. It belongs once in the failure path, keyed on the size.      | Fixed: one rule, in `failure_record_and_raise`.                                           |
| BL7  | `tests/pgtap/body-limit.sql`          | The test checks neither the message nor that the check runs before validation.                                   | Fixed. The message test failed before the fix. The order test is a guard.                 |
| BL8  | branch                                | Committed without `make check`.                                                                                  | Fixed: each commit passes `make check`.                                                   |
| BL9  | RFC 0034                              | It cites RFC 0030, which is not on `main`.                                                                       | Fixed: RFC 0034 cites ADR B04.                                                            |
| BL10 | `sql/5-procedure.sql`                 | The size and the limit are computed twice when the check fails.                                                  | Fixed: the size is read from the stored value. It is computed again only for the message. |

## kernel-changes (RFC 0030)

RFC 0030 is on `main` since 2026-11-29, deferred. These findings stay open until it is revised.

| ID   | Finding                                                                                                               | State |
| ---- | --------------------------------------------------------------------------------------------------------------------- | ----- |
| KC1  | A replay must run a migration's SQL, but the event stores only `{source, sha256}`.                                    |       |
| KC2  | The replay runs in one transaction with deferred constraints, so a migration that alters `event_streams` fails there. |       |
| KC3  | Only migrations store a hash, so a changed structure file is not found.                                               |       |
| KC4  | No contract for `table altered` is planned.                                                                           |       |
| KC5  | The subject of "kernel migrated" is not named. With "derived behavior", the structure trigger breaks on it.           |       |
| KC6  | A migration runs in a transaction, so `CREATE INDEX CONCURRENTLY` still cannot be a migration.                        |       |
| KC7  | The check for `table altered` is also true before the definition runs, so it checks nothing.                          |       |
| KC8  | The deploy step does not check that a missing file sorts after the last applied file.                                 |       |
| KC9  | Nothing detects an in-place change of `sql/` after deployment.                                                        |       |
| KC10 | Moving migrations to `lineage/` loses the stricter Squawk rules of `migrations/`.                                     |       |

## concurrent-indexes (RFC 0031)

| ID   | Finding                                                                                                                | State                                                                                                                                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI1  | The structure trigger runs and checks every "derived behavior" event, so the new kinds and the result events break it. | Built by the RFC 0031 consumer design (lineage 0099–0104, `qa/concurrent-indexes.js`). The structure trigger ignores the three new events.                                                                                                                      |
| CI2  | A replay in one transaction cannot wait for a build.                                                                   | Built by the RFC 0031 consumer design (lineage 0099–0104, `qa/concurrent-indexes.js`). A stored "succeeded" builds the index without `CONCURRENTLY`.                                                                                                            |
| CI3  | A replay copies the stored result events, and its own job appends a second result.                                     | Built by the RFC 0031 consumer design (lineage 0099–0104, `qa/concurrent-indexes.js`). The entry point queues, not the projection, so a replay appends no second result.                                                                                        |
| CI4  | Two queued jobs on one index can run out of event order.                                                               | Built by the RFC 0031 consumer design (lineage 0099–0104, `qa/concurrent-indexes.js`). pg_cron runs one builder run at a time, in queue order.                                                                                                                  |
| CI5  | Without the append check, a job runs any statement as the owner.                                                       | Built by the RFC 0031 consumer design (lineage 0099–0104, `qa/concurrent-indexes.js`). The entry point accepts only one index statement for the named index.                                                                                                    |
| CI6  | The result trigger runs inside pg_cron's launcher. An error or a wait there stops every job.                           | Replaced: the launcher runs such a trigger (RFC 0031, F1). The consumer design has no result trigger.                                                                                                                                                           |
| CI7  | pg_cron starts a queued run when the previous run ends, so a long build can run twice and report twice.                | Built by the RFC 0031 consumer design (lineage 0099–0104, `qa/concurrent-indexes.js`). The builder reads the result from `pg_index` and records it once.                                                                                                        |
| CI8  | No contracts or guards for the new kinds are planned.                                                                  | Built by the RFC 0031 consumer design (lineage 0099–0104, `qa/concurrent-indexes.js`). Contracts in `sql/9-init.sql`. The append entry point rejects all three events.                                                                                          |
| CI9  | Job connections, `cron.use_background_workers` and the package pin are not covered.                                    | Replaced: CI9 rests on a false premise (RFC 0031, F1). Built by the RFC 0031 consumer design (lineage 0099–0104, `qa/concurrent-indexes.js`). Background workers, extension 1.6 and the Dockerfile pin 1.6.7 are checked (`qa/integration.js`, `qa/config.js`). |
| CI10 | The RFC refers to item numbers of a git-ignored file.                                                                  | Fixed: RFC 0031 cites RFCs. Merged into `main`.                                                                                                                                                                                                                 |

## quiet-filters (RFC 0033)

| ID  | Finding                                                                                                     | State                                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| QF1 | For a group-only filter, no index gives the new order, so each read sorts all matches (109 ms in RFC 0021). | Fixed: a group alone reads its group index, 3–5 buffers. The three group indexes cost about 1 % on a lifecycle step (RFC 0033).                            |
| QF2 | Filters used together, or a consumer filter alone, have no index for the new order.                         | Fixed for filters together: the subject or consumer index, 4 buffers. Fixed for a consumer filter alone by RFC 0033 B3: 10–12 buffers, not the time index. |
| QF3 | A plan test can only check a copy of the query text, not the function.                                      | Fixed: the capacity benchmark reports the plan of each filter of the real function. pgTAP checks the settings and the rows (RFC 0033).                     |
| QF4 | The range filter depends on planner behavior that is not documented.                                        | Fixed: sorting is off during the call. The plans held at 100,000 and 1,000,000 rows and with `random_page_cost = 1.1` (RFC 0033).                          |
| QF5 | Extended statistics on `(event_subject, finalized IS NULL)` fix the named cause, with no query change.      | Rejected: ANALYZE samples about 30,000 rows and never sees the rare rows (RFC 0033).                                                                       |
| QF6 | Step 2 edits `lineage/0070`, which is not on `main`.                                                        | Fixed: the plan names `lineage/0073`.                                                                                                                      |
| QF7 | The RFC refers to item numbers of a git-ignored file.                                                       | Fixed: RFC 0033 cites RFC 0021.                                                                                                                            |
| QF8 | Step 5 is already done.                                                                                     | Fixed: step 5 says that RFC 0021 already refers to RFC 0033.                                                                                               |

## pacing-and-schedules (RFC 0035)

| ID   | Finding                                                                                                                             | State                                                                                                                     |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| PS1  | A replay runs the projections that create pg_cron jobs, and the jobs append new events during the replay (ADR B02).                 | Resolved: projections create no job, and one system job decides in the live path (RFC 0035, decision 2).                  |
| PS2  | The due time is in no event, so a replay delivers the work early.                                                                   | Resolved: "event queued" stores the due time (RFC 0035).                                                                  |
| PS3  | Credit grows only while the job runs, so a quiet group waits for its first event.                                                   | Resolved: a sliding window, so a quiet group gets its first event at once (RFC 0035, decision 1).                         |
| PS4  | The cap equals one run's credit, so jitter and rounding lose credit, or give none.                                                  | Resolved: no credit and no cap (RFC 0035, decision 1).                                                                    |
| PS5  | Queue rows are never deleted, so "the queue is empty" is never true. A job that removes itself races a publication that creates it. | Resolved: one job that never removes itself (RFC 0035, decision 2).                                                       |
| PS6  | Other paths read the run's own event, not the scheduled event: the assignment, `event_read`, the subscriptions.                     | Resolved: a run publishes a normal event, then "schedule run" (RFC 0035, decision 3).                                     |
| PS7  | Work that is not due stays in the index that each assignment reads.                                                                 | Resolved: work that is not due has its own partial index (RFC 0035).                                                      |
| PS8  | Each run is a new connection, so a "connection registered" event each run, and pg_cron runs at most 32 jobs at a time.              | Resolved: one job keeps one connection for each run of about 55 s (RFC 0035, decision 2).                                 |
| PS9  | No design for how a job fires at a due time.                                                                                        | Resolved: the job loops each 100 ms and assigns due work after its time (RFC 0035, decision 2).                           |
| PS10 | The minute field cannot express 60 minutes or more, and uneven steps lose credit.                                                   | Resolved: the pace counts whole seconds in a window, with no cron interval (RFC 0035, decisions 1 and 2).                 |
| PS11 | The credit depends on clock time, not on events (presentation review). Replay cannot repeat it.                                     | Resolved: the window times come from event IDs, so a replay repeats them. A replay test checks it (RFC 0035, decision 1). |

## accept-e01

| ID  | Finding                                                                                                | State                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| E1  | RFC 0003 made acceptance depend on a benchmark against wildcards and a routing table, which never ran. | Decided: `ltree` patterns on the subject and the event name, with a routing table (RFC 0038). Built and benchmarked. |
| E2  | The 1,500 per second evidence has one subscription, so it says nothing about matching cost.            | Noted in ADR E01 on `accept-e01`.                                                                                    |
| E3  | Any writer's pattern runs in the transactions of other writers. The ADR does not name the risk.        | Fixed on `accept-e01`: the ADR names the risk.                                                                       |
| E4  | The match is an unanchored search, and case-sensitive, while event names are lowercase.                | Fixed on `accept-e01`: the ADR names the search and the case.                                                        |
| E5  | The ADR names no RFC for its open question (SOP 0001).                                                 | Fixed on `accept-e01`: the open question cites RFC 0036.                                                             |
| E6  | The ADR restates the implementation.                                                                   | Fixed on `accept-e01`: the decision no longer restates the implementation.                                           |
| E7  | The header and the index of RFC 0017 do not show the outcome.                                          | Fixed on `accept-e01`: the RFC 0017 header and index show the outcome.                                               |
| E8  | The ADR does not cite RFC 0003 or RFC 0021.                                                            | Fixed on `accept-e01`: the ADR cites RFC 0003, RFC 0017, RFC 0019 and RFC 0021.                                      |

## failure-connection (RFC 0006)

| ID  | Finding                                                                                                                  | State                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| FC1 | The storm bound is not lost: the limit of 8 holds. Kept connections use up the slots, so later failure records are lost. | Fixed: the storm bound holds, and later failure records are lost.                           |
| FC2 | The index date of RFC 0006 is not updated.                                                                               | Fixed.                                                                                      |
| FC3 | The header date and outcome are not updated.                                                                             | Fixed.                                                                                      |
| FC4 | The earlier "possible improvement" line does not point to the decision.                                                  | Fixed: it points to "Kept connection".                                                      |
| FC5 | The new section is prose, not a list.                                                                                    | Fixed: a list.                                                                              |
| FC6 | The condition to revisit has no measurable threshold.                                                                    | Resolved: the failure table and `dblink` are removed, so no threshold is needed (RFC 0041). |

## presentation-notes (RFC 0022)

| ID   | Finding                                                                                                    | State                                                                          |
| ---- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| PN1  | It cites RFCs that are not on `main`.                                                                      | Fixed: RFC 0035 is named with its branch. RFC 0030 is no longer cited.         |
| PN2  | It describes the dead-letter list as if it exists.                                                         | Fixed: the list is built and tested.                                           |
| PN3  | K is wrong: clients still append system events, such as "event finalized".                                 | Fixed.                                                                         |
| PN4  | "No work is processed twice" leaves out its condition: work starts after the confirmation commits.         | Fixed: the condition is stated.                                                |
| PN5  | 15 to 160 ms holds only for unconfirmed work, and only while publications follow.                          | Fixed.                                                                         |
| PN6  | The limits of the failed-host detection are left out.                                                      | Fixed: about 60 s with the defaults, and no effect over a Unix-domain socket.  |
| PN7  | The developer's constraint for P (no state-like conditions) was removed, which hides the conflict in PS11. | Fixed: restored, with the conflict in PS11.                                    |
| PN8  | N still gives figures from the earlier benchmark design.                                                   | Fixed: the figures are marked as from the earlier design. They need a new run. |
| PN9  | The index date is not updated.                                                                             | Fixed.                                                                         |
| PN10 | The note that pg_cron follows SOP 0008 was removed.                                                        | Fixed.                                                                         |

## Follow-up

Two code reviews at high effort checked the fixes before the merge. They found a regression
in the first M5 fix (named branches), two gaps in the first M8 fix (trigger names on other
tables, replacements that change nothing or only grant), and weak checks in the M2 and M3
tests. Each one is fixed, with a test that failed first where a test can fail.

## Decisions for the developer

1. ~~**PS11:** pacing needs a design that a replay can repeat.~~ Decided: a sliding window
   from event times, built (RFC 0035, ADR E04).
2. ~~**E1:** accept ADR E01 now, or first run the benchmark that RFC 0003 asked for.~~
   Decided: ltree patterns, built and benchmarked (RFC 0038, ADR E01).
3. ~~**QF5:** try extended statistics before the query rewrite.~~ Measured and rejected (RFC 0033).

The raw review outputs of `main`, `dead-letters`, `body-limit`, `quiet-filters` and
`accept-e01` are in `.agents/reviews/2026-11-23/`.

- 2026-11-25: benchmarks after the merges. The body limit check costs about 6 µs on each
  append. The DL3 fix searched the queue on each assignment and made whole writes 6–28
  percent slower. A draining mark in the projections replaced the search, and the speed is
  back within the spread of the baseline (RFC 0029, "Cost").

## Open for later (audit follow-up, 2026-11-29)

The audit of the RFCs and ADRs against the code was worked through and merged (`97755b5`).
These items stay open. The developer: record them, and take them up later.

| ID  | Item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Next step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OL1 | The quick profile after the merge flags `publish-history-1000` and `publish-history-1000000` at 4 writers: CPU for each event +32 % and +28 % against `main-2026-11-29.json`, and +32 % and +31 % in a second run. An A/B on these cells, limits set before the run (regression when both runs of `97755b5` cost more than both runs of `aa25120`, by more than 2 times the spread of one commit): confirmed. `aa25120` 1169 and 1136 µs, 1218 and 1240 µs. `97755b5` 1427 and 1406 µs, 1482 and 1514 µs. About +22 %. `dfacad5` (A5 alone) 1307 and 1173 µs, 1306 and 1247 µs, within the spread of `aa25120`, so A5 is not the cause. The likely cause is A1 (`599e0db`): the waiting queries with the group as a range, or the due batch. Host load 2–9 during the runs. Reports `capacity/ol1-*.json`. | Cause found and fixed. A/B: `publish-history-1000` passes, `publish-history-1000000` no decision (−7 %). See "OL1: cause and fix" below. Retired (2026-12-16).                                                                                                                                                                                                                                                                                                                                                  |
| OL2 | B1, the pace row against a count over a queue index: closed 2026-12-11. Run 3 on sds-01 is valid; keep the pace row (RFC 0035, "Result of run 3").                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| OL3 | The cells with an empty queue at the start switch between two costs. M5 reports `main-2026-11-28-night.json` and `main-2026-11-29.json`: at 1 writer, `publish-single-group` and `publish-patterns-10000` take about 0.83 or 1.24 ms of database CPU for each event, and `publish-fanout` about 3.9 or 5.7 ms. `publish-patterns-100`, `-1000`, `publish-large-body`, `publish-distinct-groups`, `publish-churn-*` and `publish-unassigned` also switch, also at 2 and 4 writers. The history cells do not switch. Both quick runs flag the cells against the full run.                                                                                                                                                                                                                                    | Find what switches between the two modes. See "OL3: limits, set before the run" and its revisions below. Cause confirmed for `publish-fanout`, and rare. Not reproduced for `publish-single-group` and `publish-patterns-10000` (2026-12-23). Cause found and fixed in the harness (option A, `be607c8`). Stage 4 accepted it, and stage 5 passed L8 ("OL3: result of stage 5, and the end of the item"). The product question is item 36. Retired (2026-12-23).                                                |
| OL4 | A due backlog after downtime still costs about D²/(2k) row reads, for k choices in each step (RFC 0035, "Limits that remain"). With one free consumer the batch gains nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Measured (2026-12-12 and 2026-12-13, RFC 0035, "Result of the measured runs" and "Result of part A after change 13"). The reads follow D²/(2k), times 2 with 100 consumers and times 3 with 200. No step was longer than 750 ms. The Plan row fails: from 10,000 due rows the batch read leaves `consumer_queues_due`. Resolved by RFC 0062 (2026-12-14): the step reads due work in the order of the due times, the reads for each step do not grow with D, and 100000x1 drains in 297 s against 998 s.        |
| OL5 | The refill of the due batch, after 100 choices in one step, has no test. It needs more than 100 free consumers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Resolved (2026-11-29). pgTAP `due-work.sql`, "when a full due batch is used up, the step reads the next batch after its last event ID, and assigns in event order with the waiting work". The test creates the assignment again with a batch of 2, in its rolled-back transaction. One step with 5 consumers chooses 2 due rows, a waiting row between the batches, and 2 due rows after the refill. It fails when the keyset bound is removed, or when the step never reads a second batch. No product change. |
| OL6 | After a cluster start, paced and due work waits for the first pacer run, because pg_cron does not start a job in the minute when its scheduler starts. The first run is at the next minute boundary: up to about 1 minute, largest measured 50 s. The pacer probe allows 2 minutes. Live work is not affected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Decided (developer, 2026-11-29): accepted. Documented for operators in RFC 0035 ("The job") and SOP 0010, step 6.                                                                                                                                                                                                                                                                                                                                                                                               |
| OL7 | RFC 0040: pg_hint_plan measurements.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Deferred.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| OL8 | RDS probes: group locks with more than 0.5 CPU (audit B2), and the RDS check of RFC 0024.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Run on RDS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### OL3: limits, set before the run (2026-12-11)

**Leads, not a cause.** The M5 reports of the OL3 row also show:

- In 22 of 22 slow 1-writer samples of the single-group type, the SELECT of
  `consumer_queues_select_consumer` (lineage 0027) is in the top 10, at 240–440 µs a call.
  It is not there in a fast sample. In `publish-unassigned`, another queue statement goes
  from 28 to 168 µs a call.
- The top 10 is not a sure marker: one slow fanout sample does not list the statement.
- All windows are at the CPU quota, so each statement is slower in a slow sample.
- Each measurement copies a frozen template, so the switch must come from inside the run.
- The structure changed after these runs, so the modes can be different now.

**Hypotheses.** H1: autovacuum analyzes `consumer_queues` of the run database at a random
time. The empty seed has the statistics of 0 rows, so the cached PL/pgSQL plans change. H2:
another event changes a cached plan, generic or custom, while the queue grows.

**Harness.** Each measurement records `diagnostics`: the scans, the autovacuum analyses
and the size estimates of `consumer_queues`, `consumers` and `log`, the scans of each queue
index, the window times from the database clock, the commits in each second and each queue
statement. `EXPLAIN=1` records the plan shapes of 1 statement in 20. `PROBE` forces
`no-autovacuum`, `analyze-at-1s`, `force-generic-plan` or `force-custom-plan`.

**Host.** sds-01 (i7-11700KF) through the adapter: the database has 0.5 CPU and 1 GiB, the
load generator 2 CPUs and 2 GiB. A run starts when the 1-minute load is below 8 (half of 16
threads). All runs of one comparison use one host and one structure. The M5 values are
history only.

**Cells.** `publish-single-group`, `publish-fanout`, `publish-patterns-10000`, and
`publish-history-1000` as the control.

| ID  | Rule                                                                                                                                                                                                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | A sample is valid when the report is complete, it has 0 errors, and it has no `generator_limited` flag. `cpu_quota_saturated` is expected and recorded. Replace a run that is not valid, at most 3 times.                                                                                                                                                                 |
| L2  | F is the third lowest valid sample of a cell in phase 1. A sample is fast at most at 1.12 × F, and slow at least at 1.25 × F (the margin of `bench-compare`). Other samples are "between".                                                                                                                                                                                |
| L3  | Reproduced: a cell has at least 4 fast and at least 4 slow samples of 30, and the control has at least 27 fast samples of 30. Not reproduced: at most 1 slow sample in each of the three cells, with a valid control. Other results: no decision; repeat phase 1 once.                                                                                                    |
| L4  | Fingerprint: one diagnostic field with one threshold puts at least 95 % of the fast and the slow samples of each cell on the correct side.                                                                                                                                                                                                                                |
| L5  | Cause confirmed: L4 holds, the explain pass shows two plans of one statement that the fingerprint ties to the two modes, and one probe gives at least 11 fast of 12 while its opposite gives at least 11 slow of 12, in each cell. Rejected: a probe pair leaves 3 or more samples of each mode. After two rejected hypotheses: "no cause found", with the evidence.      |
| L6  | Fix, a comparison: A (now) and B (the fix) alternate on one host, 15 samples for each side and cell at 1 writer, and 2 quick runs for each side at 4 writers. B is better when its median CPU for each event is below the median of A by more than the p25–p75 of the fast samples of A, and B has at most 1 slow sample in each cell. Otherwise A and B are equally fit. |
| L7  | Upper limit: B is removed when its median, in a cell and writer count, is above the median of the slow samples of A in that cell. A fix that costs more than the slow mode is worse than the switch.                                                                                                                                                                      |
| L8  | Quick runs: 3 quick runs of the cells against a reference of the same host and structure. `bench-compare` with its default margin flags none of the three cells at 1 writer. A flag gets the one rerun of SOP 0006, and a flag that stays is a failure. The margin does not change.                                                                                       |

**Runs.** One at a time on sds-01. `C` is
`publish-single-group,publish-fanout,publish-patterns-10000,publish-history-1000`. Each
command is `node .agents/qa/swarm.js bench <name> --profile quick --only C --max-load 8` with:

| Phase       | Name and more options                                                                        | Repeats                      |
| ----------- | -------------------------------------------------------------------------------------------- | ---------------------------- |
| 1 Reproduce | `ol3-r-NN --writers 1 --repetitions 3`                                                       | 10, 30 samples for each cell |
| 2 Plans     | `ol3-explain-N --writers 1 --repetitions 3 --explain`                                        | 2, up to 4                   |
| 3 Probes    | `ol3-probe-<probe>-N --writers 1 --repetitions 3 --probe <probe>`                            | 4 for each probe             |
| 4 Fix A/B   | after the developer decides where the fix goes                                               | 5 + 2 for each side          |
| 5 Reference | `ol3-reference-<date> --profile capacity`, then 3 × `ol3-quick-N`, each with `bench-compare` | 1 + 3                        |

Phase 3 runs `no-autovacuum` and `analyze-at-1s` first. The plan probes run only when H1
is rejected.

### OL3: revision of 2026-12-22, before the first run

This revision replaces the host, the cells, the runs and the rules L1, L3, L4, L5 and L8 of
"OL3: limits, set before the run". The text of 2026-12-11 stays as it was. The rules L2, L6
and L7 do not change. The stage numbers stay. No measured run of OL3 exists before this
revision.

**Reasons.**

- `analyze-at-1s` does not stop autovacuum, so it is not the opposite of `no-autovacuum`.
- The report kept only `autoanalyzed_in_window`, not the time of the analyze. The queue is
  empty before the window, so the cost of a sample is a mix of two plans, and the mix
  follows the time of the analyze.
- In `rfc0055-step4-run2` (sds-01, 0.5 CPU), 4 of 60 publish windows with queue rows had an
  autoanalyze of `consumer_queues`, with no clear step of cost. At that frequency, 30
  samples give about 2 such windows, and L3 needs 4 slow samples. Thus stage 1 can fail to
  reproduce when H1 is true. The probes therefore run after each result of stage 1.
- The host of 2026-12-11 (0.5 CPU) is out of date. RFC 0061 (M8) gives a reserved pair with
  no quota.

**Authority for runs at the same time.** The developer wrote in the session on
2026-12-22: "but you can run some of these in paralllel no? I mean what's the point with
running them in isolation if we can't rely on simultanious tests taking place at the same
time?" SOP 0019, "Runs at the same time", gives the rules.

**Harness, added.** `AUTOANALYZE_OFFSET_MS=<n>` (`--autoanalyze-offset-ms`), only with
`PROBE=no-autovacuum`, runs `ANALYZE consumer_queues;` one time, n ms after the start of
each window (1 to less than the window). The sample records `probe_analyze.offset_ms`,
`started_ms` and `analyze_ms`. `diagnostics.tables.<table>.autoanalyzed_at_ms` is the end of
the last autoanalyze of the table, in ms from the start of the window, or null when it is
not in the window. The offset is a condition of `bench-compare`
(`autoanalyze_offset_ms`).

**Host.** sds-01 through the adapter. The database is on the reserved pair `6,14` in
`bench.slice`, with no CPU quota and 1 GiB (RFC 0061, M8). The load generator has 2 CPUs and
2 GiB. All runs of stages 1 to 3 use the pair `6,14` and the commit of this revision (R).
Each run has `--max-load 12`: the load counts the tasks that wait for the disk, so
`--max-load 8` refuses a run with one neighbor. 12 is the headroom rule of the adapter (16
threads less 4). The start gate of SOP 0019 (rule 8) stays the gate of the database CPUs.
One `bench` run of a structure at a time (SOP 0019, rule 3).

**Cells (C5).** H, the host control `publish-no-subscriptions` (the same path with no queue
row), `publish-single-group`, `publish-fanout`, `publish-patterns-10000`, and
`publish-history-1000` (P, the plan control).

**Isolation.** Only the database CPU for each event, the counts and the plan shapes are
judged. No rate and no latency: the disk and the CPUs of the load generators are shared. No
measurement of the effect of a neighbor on this host exists. Stage 1 gives the first one.

| Stage       | Alone? | Why                                                                                                                            |
| ----------- | ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 1 Reproduce | No     | The limits are 12 % and 25 %. The risk is a false slow sample. Its guards: P at 27 of 30, rule D, and L4, which needs a count. |
| 2 Plans     | No     | Plan shapes are not times.                                                                                                     |
| 3 Probes    | No     | The arms alternate. A neighbor cannot put 11 of 12 samples of each arm on opposite sides.                                      |
| 4 Fix A/B   | Yes    | Its margin is the p25–p75 of the fast samples, a few percent. Cache, memory bandwidth and turbo frequency can give that much.  |
| 5 Reference | No     | The margin is 25 %, and L8 judges only the CPU for each event.                                                                 |

Stage 4 runs with no other container with the label `eventlog.qa.run` on the host.

**Rule D, a disturbed run.**

- F_H is the third lowest sample of H at 1 writer in the first 10 valid runs of stage 1. A
  replacement does not change it.
- A run is disturbed when 2 or 3 of its 3 samples of H are above 1.12 × F_H. Stage 1 is
  judged after its 10 runs.
- A disturbed run does not count. Its report stays, and this RFC lists it. Start a new run
  with the same options.
- L1 and D together replace at most 3 runs in a stage. At the fourth, stop the stage, and
  run it again with no other benchmark container.
- One sample of H does not clear one sample of a cell, because a neighbor can change in
  seconds. No decision uses one sample.
- Recorded for each run, not judged: the busy share of the CPUs `4,5,7,12,13,15` and the
  I/O pressure (`environment.start.host`, `environment.end.host`), and
  `generator_event_loop_p99_ms` of each sample.

| ID  | Rule, revised                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L1  | A sample is valid when the report is `complete` with no environment problem, the label is `reserved` at the start and the end, the CPU list in effect is `6,14`, it has 0 errors, and it has no `generator_limited` or `generator_allocation_limited` flag. Replacement: rule D.                                               |
| L2  | No change. The value is the CPU for each event at 1 writer. F of a cell uses the 30 samples that count.                                                                                                                                                                                                                        |
| L3  | No change to its three results. New: stages 2 and 3 run after each result. A second "no decision" continues as "not reproduced".                                                                                                                                                                                               |
| L4  | The field must be a count, a size estimate, a plan shape or `autoanalyzed_at_ms`, not a duration or a CPU time. With fewer than 4 slow samples, L4 does not apply, and the record says "forced only".                                                                                                                          |
| L5  | The H1 pair. Arm N is `no-autovacuum`. Arm A is `no-autovacuum` with the analyze at 500 ms. 12 samples for each arm and cell. Each cell has its own result (below).                                                                                                                                                            |
| L8  | The reference is `--profile capacity --only C5`. `bench-compare` with its default margin flags no CPU for each event of the three cells at 1 writer. A rate flag is recorded, not judged. A quick run is disturbed when H at 1 writer has a CPU flag: replace it one time. The rerun of SOP 0006 and the margin do not change. |

**L5, the results of each cell.**

- **Switch:** one median is at least 1.25 times the other, and at least 11 of 12 samples of
  each arm are on their side of the geometric mean of the two medians.
- **No switch:** the ratio of the medians is below 1.12, and no arm has two modes.
- **Two modes in arm N** (3 or more fast and 3 or more slow samples, L2): H1 is rejected,
  because the switch needs no autovacuum. Go to the plan probes.
- **Other results:** no decision. Repeat the pair one time, and judge 24 samples with 22 of
  24. A second "no decision" counts as "no switch", and the record says "H1 not decided".
- **Cause confirmed:** a switch, and in the explain pass of arm A one queue statement has a
  plan shape with `first_ms` after the analyze that does not occur in the explain pass of
  arm N. L4 also, when it applies.
- **L3 "Reproduced", arm N has at least 11 of 12 fast, and no switch:** autovacuum is
  necessary, but the analyze of the queue is not sufficient. Record it as the first rejected
  hypothesis. Read the tables that autovacuum handled in the slow samples of stage 1. Write
  the next probe as a new revision before its run.
- At 500 ms, 90 % of the window is after the analyze. The pair finds a switch when the
  modes differ by 1.28 or more.
- The plan probes run only when L3 is "Reproduced" and H1 is rejected. After two rejected
  hypotheses: "no cause found".

**Branch "not reproduced".**

- The pair shows a switch: the cause is real and rare. Record the frequency of stage 1.
- The pair shows no switch: run the pair one time with `--cpu 0.5`, the condition of M5.
  Then record the result, run stage 5, and set `Next step: The developer decides: close the
  item, or keep it`. `Done when` does not change.
- At the quota, L1 expects and records `cpu_quota_saturated`. Rule D does not apply, because
  the pauses of the quota gave H a spread of 1.29 in `rfc0055-step4-run2`. The guard is the
  alternation of the arms. "Two modes" uses F of arm N of the branch.

**Limit of stage 1.** Its frequency is for `--only C5`. The autovacuum launcher divides its
time between the databases of the volume, so a full run can have another frequency.

**Runs.** Each run starts from a clean detached worktree at R, with `.agents` linked to the
`.agents` of the main tree. R contains `1bf35b7`, so the adapter gives the image its own tag.

```sh
C5=publish-no-subscriptions,publish-single-group,publish-fanout,publish-patterns-10000,publish-history-1000
B="--profile quick --only $C5 --writers 1 --repetitions 3"
A="--cpuset 6,14 --cgroup-parent bench.slice --max-load 12 --timeout 20"
S="node .agents/qa/swarm.js bench"
```

| Stage                               | Command                                                                                                                                                                                | Runs          |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Smoke, not measured                 | `$S ol3-smoke-offset --profile quick --only $C5 --writers 1 --repetitions 1 --probe no-autovacuum --autoanalyze-offset-ms 500 --cpuset 6,14 --cgroup-parent bench.slice --max-load 12` | 1             |
| 1 Reproduce                         | `$S ol3-r-NN $B $A`                                                                                                                                                                    | 10 (01 to 10) |
| 2 Plans, no probe                   | `$S ol3-explain-K $B --explain $A`                                                                                                                                                     | 2             |
| 3 Probes, arm N                     | `$S ol3-probe-none-K $B --probe no-autovacuum $A`                                                                                                                                      | 4             |
| 3 Probes, arm A                     | `$S ol3-probe-analyze-K $B --probe no-autovacuum --autoanalyze-offset-ms 500 $A`                                                                                                       | 4             |
| 2 Plans of the arms, after a switch | `$S ol3-explain-none-1 $B --probe no-autovacuum --explain $A` and `$S ol3-explain-analyze-1 $B --probe no-autovacuum --autoanalyze-offset-ms 500 --explain $A`                         | 1 + 1         |
| Branch at the quota                 | `$S ol3-probe-q-none-K $B --probe no-autovacuum --cpu 0.5 $A` and `$S ol3-probe-q-analyze-K $B --probe no-autovacuum --autoanalyze-offset-ms 500 --cpu 0.5 $A`                         | 4 + 4         |
| Plan probes                         | `$S ol3-probe-force-generic-plan-K $B --probe force-generic-plan $A` and `$S ol3-probe-force-custom-plan-K $B --probe force-custom-plan $A`                                            | 4 + 4         |
| 5 Reference                         | `$S ol3-reference-<date> --profile capacity --only $C5 $A`                                                                                                                             | 1             |
| 5 Quick                             | `$S ol3-quick-K --profile quick --only $C5 $A`, each with `make bench-compare`                                                                                                         | 3             |

- The order of the arms in stage 3 and in the branch: N, A, A, N, N, A, A, N.
- **Names of replaced runs.** The adapter refuses a name that exists, and keeps the report
  of a failed run. A run that L1 or D replaces keeps its report and its name. Its
  replacement takes the next free number of its stage (for example `ol3-r-11`, or
  `ol3-probe-none-5`), with the same options. A run that the adapter refuses before its
  start (no report) starts again with the same name.
- **Smoke.** It builds the seeds and proves the option. It passes when the report is
  `complete`, the label is `reserved`, each sample has `probe_analyze.offset_ms` 500 and
  `started_ms` from 500 to 650, the `autoanalyze_count` of `consumer_queues` is 0, and its
  `reltuples` is above 0 after the window in the cells with a queue.
- Stage 5 uses the commit of the fix, or R when no fix changes the code. Stage 4 runs after
  the developer decides where the fix goes.

**Estimate (RFC 0064).**

- Process time: about 2.5 hours serial for stages 1 to 3 and 5. No run of these cells on a
  reserved pair exists.
  - `make format` 71 s, `make lint` 189 s, `make check` 682 s (RFC 0061, 2026-12-22): 1
    run each.
  - A `bench` run with 15 samples: about 3 to 4 minutes (9.9 s for each sample in
    `rfc0055-step4-run2`), 22 runs, and at most 3 more in each stage.
  - Reference: about 8 minutes. Quick: about 3 minutes, 3 runs. The image build and the
    seeds of the first run: unknown.
  - Branch at the quota or plan probes: 8 more runs each. Stage 4: not known before the
    decision.
  - Elapsed time: the serial time, because the item has 1 run at a time. Up to 3 runs of
    other items run at the same time on other pairs.
- AI work: 300k to 500k tokens.

| Resource | Configured limit                         | Expected peak                              | Observed use |
| -------- | ---------------------------------------- | ------------------------------------------ | ------------ |
| CPU      | database `6,14`, no quota; runner 2 CPUs | 2 logical CPUs and 1 CPU                   | unknown      |
| RAM      | database 1 GiB; runner 2 GiB             | below 1 GiB                                | unknown      |
| Storage  | none                                     | one new volume with 5 small seeds: unknown | unknown      |
| Time     | 20 minutes for each run                  | 2.5 hours                                  | unknown      |
| I/O      | none                                     | one WAL flush for each commit: unknown     | unknown      |

### OL3: run commit (2026-12-22)

The coordinator decided this note on 2026-12-22, before the first measured run. The commit
of the runs and the name of the smoke change. The rules of the revision of 2026-12-22 do not
change.

- **Reason 1.** The adapter adds `--cache cpu-<pair>` to each `bench` run with `--cpuset`, so
  that runs on different pairs have their own data volume (`eventlog-bench-<hash>-cpu-6_14`).
  R (`37a9996`) does not read `--cache`, and its smoke run failed before its first sample
  (receipt `b191796e`, no report). Commit `635002e` adds the option.
- **Reason 2.** The smoke `ol3-smoke-offset` at `635002e` (receipt `77899cec`) failed one
  criterion: in `publish-history-1000`, `probe_analyze.started_ms` was 499.85, below 500.
  The other criteria passed. Cause: a Node.js timer can fire up to 1 ms before its time on
  the clock of `performance.now()` (on m3, 2 of 300 timers of 20 ms, the earliest at 19.22
  ms). Commit `86844aa` waits until the offset has passed on that clock. It is a defect fix
  (SOP 0005, "Defects"). The smoke criterion does not change.
- **Run commit:** `86844aa`. It contains `37a9996`, `635002e` and the fix. The text of
  `seedTemplate` is the same as in R. "R" in the revision of 2026-12-22 is this commit.
- **Smoke name:** `ol3-smoke-offset-2`, because the adapter refuses a name that exists. The
  report `ol3-smoke-offset` stays.

### OL3: result of the smoke and stages 1 to 3 (2026-12-22)

All runs: sds-01, database on `6,14` in `bench.slice` with no quota and 1 GiB, run commit
`86844aa`, a clean detached worktree with `.agents` linked, `--max-load 12`. The commands
are the commands of the revision of 2026-12-22. The reports are in
`.agents/benchmarks/capacity/`, with the names below. CPU values are the database CPU for
each event at 1 writer, in µs.

**Smoke.** `ol3-smoke-offset` at `635002e` failed one criterion (see "OL3: run commit").
`ol3-smoke-offset-2` (receipt `5e10a7fb`, alone) passed: report `complete`, label `reserved`,
`probe_analyze.offset_ms` 500 and `started_ms` 500.2 to 501.1 in each cell, `autoanalyze_count`
of `consumer_queues` 0, and `reltuples` above 0 after the window in each cell with a queue.

**Stage 1, reproduce (19:52 to 20:17 UTC).** 12 runs, `ol3-r-01` to `ol3-r-12`. Each run is
valid by L1 (`complete`, no environment problem, `reserved` at the start and the end, CPU list
`6,14`, 0 errors, no generator flag).

| Run      | Receipt    | Label          | Neighbors seen    | Busy % of 5 / 13 | H (3 samples) | Rule D        |
| -------- | ---------- | -------------- | ----------------- | ---------------- | ------------- | ------------- |
| ol3-r-01 | `47aaf096` | alone          | none              | 0 / 0            | 273, 271, 270 | counts        |
| ol3-r-02 | `c8422462` | alone          | none              | 0 / 0            | 273, 271, 271 | counts        |
| ol3-r-03 | `5efcdff3` | with neighbors | `bench` on `5,13` | 10 / 8           | 273, 273, 271 | counts        |
| ol3-r-04 | `faca0b10` | with neighbors | `bench` on `5,13` | 45 / 41          | 282, 290, 290 | counts        |
| ol3-r-05 | `8e0ffca9` | with neighbors | `bench` on `5,13` | 31 / 23          | 292, 320, 363 | **disturbed** |
| ol3-r-06 | `cb1f8ac2` | with neighbors | `bench` on `5,13` | 30 / 29          | 287, 288, 272 | counts        |
| ol3-r-07 | `459a4604` | with neighbors | `bench` on `5,13` | 36 / 35          | 297, 383, 283 | counts        |
| ol3-r-08 | `d6f95bb1` | with neighbors | `bench` on `5,13` | 28 / 28          | 282, 305, 420 | **disturbed** |
| ol3-r-09 | `8819726f` | with neighbors | `bench` on `5,13` | 29 / 29          | 290, 277, 295 | counts        |
| ol3-r-10 | `65b6b1aa` | with neighbors | `bench` on `5,13` | 25 / 26          | 290, 286, 276 | counts        |
| ol3-r-11 | `efe140ae` | alone          | none              | 0 / 0            | 271, 271, 270 | counts        |
| ol3-r-12 | `3063492f` | alone          | none              | 0 / 0            | 272, 272, 269 | counts        |

- F_H = 270.9 (the first 10 valid runs), so the limit of rule D is 303.4. `ol3-r-05` and
  `ol3-r-08` are disturbed. `ol3-r-11` and `ol3-r-12` replace them (2 replacements of 3).
- The busy share of CPUs 4, 7, 12 and 15 was 0 % in each run. The I/O pressure (some,
  avg60) was 1.1 to 17.5 %, highest with the neighbor. `generator_event_loop_p99_ms` was 10.6
  to 11.3 in each sample.

| Cell (30 samples that count) | F      | Fast | Slow | Between | Median | Min    | Max    |
| ---------------------------- | ------ | ---- | ---- | ------- | ------ | ------ | ------ |
| H `publish-no-subscriptions` | 270.5  | 29   | 1    | 0       | 273.1  | 269.3  | 383.0  |
| `publish-single-group`       | 2431.4 | 27   | 3    | 0       | 2462.9 | 2425.4 | 4571.3 |
| `publish-fanout`             | 9058.4 | 30   | 0    | 0       | 9133.2 | 6216.2 | 9675.5 |
| `publish-patterns-10000`     | 2429.2 | 29   | 0    | 1       | 2444.6 | 2426.7 | 2822.6 |
| P `publish-history-1000`     | 1963.5 | 28   | 0    | 2       | 1995.9 | 1962.8 | 2228.9 |

- **L3: no decision.** P has 28 of 30 fast. No cell has 4 fast and 4 slow samples, and
  `publish-single-group` has 3 slow samples, so it is also not "not reproduced".
- The 3 slow samples of `publish-single-group` (3048 and 4571 in `ol3-r-07`, 3651 in
  `ol3-r-09`) are in runs with the `bench` neighbor on `5,13`. In the same runs H and P are
  also higher. In the four runs alone, the spread of each cell (maximum less minimum, over the
  minimum) is below 1.5 %, without the `publish-fanout` sample with the autoanalyze (below).

| Cell                         | Alone: median (range), 12 samples              | With the neighbor: median (range), 18 samples | Ratio of the medians |
| ---------------------------- | ---------------------------------------------- | --------------------------------------------- | -------------------- |
| H `publish-no-subscriptions` | 271 (269 to 273), spread 1.42 %                | 287 (271 to 383)                              | 1.057                |
| `publish-single-group`       | 2432 (2425 to 2446), spread 0.83 %             | 2568 (2438 to 4571)                           | 1.056                |
| `publish-fanout`             | 9105 (9058 to 9148), 11 samples, spread 0.98 % | 9305 (9031 to 9676)                           | 1.022                |
| `publish-patterns-10000`     | 2435 (2427 to 2442), spread 0.63 %             | 2560 (2430 to 2823)                           | 1.051                |
| P `publish-history-1000`     | 1973 (1963 to 1980), spread 0.89 %             | 2123 (1968 to 2229)                           | 1.076                |

"Alone" is `ol3-r-01`, `-02`, `-11` and `-12`. "With the neighbor" is the six runs with the
`bench` run on `5,13` that count (`ol3-r-03`, `-04`, `-06`, `-07`, `-09` and `-10`). The
neighbor makes the medians 2 % to 8 % higher, and one sample 88 % higher (4571 against 2432).

- **The other mode.** On this host the frozen seed (`reltuples` 0 for `consumer_queues`) is
  the usual mode, and the faster mode follows an analyze. Thus F, the third lowest sample, is
  in the usual mode, and L2 counts a sample of the other mode as fast. One sample shows this:
  `ol3-r-11`, `publish-fanout`, repetition 3, 6216 against 9106 and 9127 (ratio 1.46, the
  ratio of the M5 modes of fanout, 5.7 / 3.9). In that window autovacuum analyzed
  `consumer_queues` at 732 ms (`autoanalyzed_at_ms`) and `log` at 711 ms. `reltuples` of
  `consumer_queues` went from 0 to 456. The commits in each second were 170, 204, 206, 205,
  206, against 178, 148, 129, 114, 105 in repetition 1. The sequential scans of
  `consumer_queues` were 4,637 against 26,656, and the consumer choice (`SELECT
  registered.consumer_id ... MAX(queued.consumer_assigned_queued_event)`) took 0.043 ms a
  call against 0.40 ms.
- **Frequency.** An autoanalyze of `consumer_queues` occurred in 2 of 180 windows of stage 1:
  the window above, and `ol3-r-05` (disturbed), `publish-single-group`, repetition 3, at
  4383 ms. In the 30 queue windows of each cell that count: 1 of 90.
- L4 does not apply: no cell has 4 slow samples. The record says "forced only".

**Stage 2, plans with no probe.** `ol3-explain-1` (receipt `3b893047`) and `ol3-explain-2`
(`1998f7c3`), both alone, with no autoanalyze in any window. All samples of a queue cell
have the same 8 shapes. In 2 of the 6 samples of `publish-fanout` and of
`publish-patterns-10000`, the pass also sampled 1 to 3 more shapes. These also read
`consumer_queues` with sequential scans. Only the read of waiting work uses an index
(`consumer_queues_waiting`). In `publish-fanout` (`ol3-explain-2`, repetition 1):

- the consumer choice: `Limit > Sort > Nested Loop Anti Join > Nested Loop > Nested Loop >
  Seq Scan on consumers registered > Aggregate > Seq Scan on consumer_queues queued`;
- the confirmation: `Update on consumer_queues q > Seq Scan on consumer_queues q`, and
  `LockRows > Seq Scan on consumer_queues q`;
- the closed-connection check: `Sort > Nested Loop > Seq Scan on consumer_queues queued >
  Seq Scan on connections_closed recorded`.

Each sequential scan reads all rows of the queue of the run, so the cost of each event grows
while the queue grows in the window. The commits in each second of the slow fanout samples
show the same.

**Stage 3, the H1 pair.** Arm N: `ol3-probe-none-1` to `-4`. Arm A: `ol3-probe-analyze-1` to
`-4`. Order N, A, A, N, N, A, A, N. All 8 runs alone, all valid by L1.

| Cell                         | Median N | Median A | Ratio | On their side (N / A) | Arm N modes | L5          |
| ---------------------------- | -------- | -------- | ----- | --------------------- | ----------- | ----------- |
| H `publish-no-subscriptions` | 271.4    | 272.1    | 1.003 | 7 / 7                 | 12 fast     | No switch   |
| `publish-single-group`       | 2443.0   | 2100.3   | 1.163 | 12 / 10               | 12 fast     | No decision |
| `publish-fanout`             | 9116.0   | 6749.4   | 1.351 | 12 / 12               | 12 fast     | **Switch**  |
| `publish-patterns-10000`     | 2441.0   | 2128.7   | 1.147 | 12 / 12               | 12 fast     | No decision |
| P `publish-history-1000`     | 1975.3   | 1985.4   | 1.005 | 8 / 8                 | 12 fast     | No switch   |

- Arm N has one mode in each cell. Thus H1 is not rejected.
- In arm A, each sample of the three cells is below each sample of arm N. The ratio of
  `publish-single-group` and `publish-patterns-10000` is below 1.25, so L5 gives "no
  decision". The revision tells this before the run: the pair finds a switch only when the
  modes differ by 1.28 or more, because the window before the analyze is in the usual mode.

**Stage 2, plans of the arms, after the switch.** `ol3-explain-none-1` (arm N) and
`ol3-explain-analyze-1` (arm A), both alone. In arm A, `probe_analyze.started_ms` was 500 to
501. In each queue cell, the queue statements of arm A have plan shapes that do not occur in
arm N, each with `first_ms` from 503 to 581, after the analyze:

| Statement                                     | Arm N (all samples)                                                                     | Arm A, after the analyze                                                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Consumer choice (`MAX(...)` of each consumer) | `... Seq Scan on consumers registered > Aggregate > Seq Scan on consumer_queues queued` | `... Seq Scan on consumers registered > Result > Limit > Index Only Scan Backward ...` (the MIN/MAX path) |
| Confirmation (`UPDATE`, `LockRows`)           | `Seq Scan on consumer_queues q`                                                         | `Index Scan using consumer_queues_pkey on consumer_queues q` (fanout)                                     |
| Held work of a closed connection              | `Seq Scan on consumer_queues ...`                                                       | `Index Scan using consumer_queues_last_confirmed` or `consumer_queues_unconfirmed ...`                    |
| Closed-connection check                       | `Sort > Nested Loop > Seq Scan on consumer_queues queued > ...`                         | `Index Scan using consumer_queues_last_confirmed`, `_unconfirmed` or `_unconfirmed_aggregate`             |

**L5, `publish-fanout`: cause confirmed.** A switch, and in the explain pass of arm A the
consumer choice and the confirmation have plan shapes after the analyze that do not occur in
arm N. L4 does not apply (fewer than 4 slow samples, "forced only"). The switch: the queue
statements of the PL/pgSQL functions plan with the statistics of an empty `consumer_queues`
(`reltuples` 0) and read the whole queue with sequential scans, so the cost of each event
grows with the queue. An ANALYZE of `consumer_queues` in the window (autovacuum, or the
probe) gives index plans, and the cost of each event falls.

**Arm A has more than one level.** The plan after the analyze depends on the statistics at
the time of the analyze (`reltuples` of `consumer_queues` after the window: 192 to 368). Each
level has its own counts of scans and its own set of queue indexes (24 samples of arm A):

| Cell                     | Level (µs)   | Samples | Sequential scans of the queue | Index scans of the queue | Other queue indexes                                                                                   |
| ------------------------ | ------------ | ------- | ----------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `publish-fanout`         | 6169 to 6326 | 15      | 2880 to 3778                  | 35701 to 48471           | `pkey`, mostly `unconfirmed_aggregate`, in some samples `unconfirmed_consumer` or `unconfirmed_group` |
| `publish-fanout`         | 6727 to 6804 | 9       | 9209 to 10118                 | 25273 to 25832           | `pkey`, in 3 samples `unconfirmed_aggregate`                                                          |
| `publish-single-group`   | 1975 to 1990 | 5       | 2327 to 2387                  | 24211 to 24703           | `pkey`, `unconfirmed_consumer`, `unconfirmed_event`                                                   |
| `publish-single-group`   | 2089 to 2104 | 9       | 5589 to 5935                  | 19455 to 19779           | `unconfirmed`                                                                                         |
| `publish-single-group`   | 2172 to 2174 | 2       | 9561 to 9602                  | 14844 to 14861           | `pkey`                                                                                                |
| `publish-single-group`   | 2253 to 2270 | 8       | 12451 to 12635                | 10855 to 11126           | none                                                                                                  |
| `publish-patterns-10000` | 1979 to 1988 | 5       | 2307 to 2397                  | 24280 to 24797           | `pkey`, `unconfirmed_consumer`, `unconfirmed_event`                                                   |
| `publish-patterns-10000` | 2083 to 2099 | 7       | 5717 to 5877                  | 19481 to 19717           | `unconfirmed`                                                                                         |
| `publish-patterns-10000` | 2160 to 2173 | 5       | 9559 to 9743                  | 14799 to 15099           | `pkey`                                                                                                |
| `publish-patterns-10000` | 2254 to 2267 | 7       | 12450 to 12683                | 10952 to 11089           | none                                                                                                  |

All levels use `last_assigned`, `last_confirmed` and `waiting` (the names drop the prefix
`consumer_queues_`). In `publish-fanout`, the two levels are about 32 % and 26 % below the
median of arm N. The sample of `ol3-r-11` (autovacuum at 732 ms) is at the lower level, 32 %.

**Stage 3, the pair repeated.** For the two cells with "no decision": `ol3-probe-none-5` to
`-8` and `ol3-probe-analyze-5` to `-8`, in the same order, all alone and valid. With 24
samples for each arm:

| Cell                         | Median N | Median A | Ratio | On their side (N / A) | L5, 24 samples                                 |
| ---------------------------- | -------- | -------- | ----- | --------------------- | ---------------------------------------------- |
| H `publish-no-subscriptions` | 271.3    | 271.4    | 1.000 | 13 / 12               | No switch                                      |
| `publish-single-group`       | 2444.9   | 2102.8   | 1.163 | 24 / 23               | No decision again: no switch, "H1 not decided" |
| `publish-fanout`             | 9120.9   | 6225.9   | 1.465 | 24 / 24               | Switch                                         |
| `publish-patterns-10000`     | 2442.0   | 2129.7   | 1.147 | 24 / 24               | No decision again: no switch, "H1 not decided" |
| P `publish-history-1000`     | 1975.4   | 1985.3   | 1.005 | 17 / 18               | No switch                                      |

**Where the work continues.** L3 of stage 1 is "no decision", so stage 1 runs one more time
(`ol3-r-13` and later, the same options). A second "no decision" continues as "not
reproduced". Then:

- `publish-fanout`: the pair shows a switch, so the cause is real and rare. The record gives
  the frequency of stage 1.
- `publish-single-group` and `publish-patterns-10000`: the pair shows no switch, so the pair
  runs one time with `--cpu 0.5`, the condition of M5 ("Branch 'not reproduced'"):
  `ol3-probe-q-none-1` to `-4` and `ol3-probe-q-analyze-1` to `-4`, in the order N, A, A, N,
  N, A, A, N.

Then the record gives the options for the fix and one recommendation, with
`Next step: The developer decides where the fix goes`.

**Runtime and use.** The 33 runs of this record (with the smoke at `86844aa`) ran from 20:51
to 21:58 local time, serial, with no other run on `6,14`. The first smoke run built the seeds
of the volume `eventlog-bench-<hash>-cpu-6_14`. Observed use, from the reports:

| Resource | Configured limit                         | Observed use                                                                  |
| -------- | ---------------------------------------- | ----------------------------------------------------------------------------- |
| CPU      | database `6,14`, no quota; runner 2 CPUs | database 8 % to 62 % of its 2 logical CPUs; load generator 0.02 to 0.19 cores |
| RAM      | database 1 GiB; runner 2 GiB             | database `memory_peak` 66 to 171 MiB                                          |
| Storage  | none                                     | run database 11 to 35 MiB (`database_bytes`)                                  |
| Time     | 20 minutes for each run                  | 30 to 100 s for each report, 2795 s for the 34 reports                        |
| I/O      | none                                     | `io_write_bytes` of the database 11 to 230 MiB at the end of a sample         |

### OL3: revision of 2026-12-23, before the repeat of stage 1

The coordinator decided this revision on 2026-12-23, after a review of the record of
2026-12-22 and before the next run. Rule D and the results of the finished stages do not
change.

- **Stage 1, repeated:** it runs with neighbors, because the developer wants runs at the same
  time (the quote of the revision of 2026-12-22). Rule D handles the neighbors. The record
  names the neighbors of each run.
- **Stage 5:** it runs with no other benchmark container on the host, as stage 4. Reason:
  L8 judges a margin of 25 %. In stage 1, the `bench` neighbor on `5,13` made one sample 88 %
  higher and the medians up to 8 % higher.

### OL3: result of the repeat of stage 1 and of the pair at the quota (2026-12-23)

All runs: sds-01, database on `6,14` in `bench.slice` with 1 GiB, run commit `86844aa`, the
worktree and the commands of the revision of 2026-12-22, `--max-load 12`. The reports are in
`.agents/benchmarks/capacity/`, with the names below. CPU values are the database CPU for
each event at 1 writer, in µs.

**Stage 1, repeated (09:21 to 09:40 UTC).** 10 runs, `ol3-r-13` to `ol3-r-22`. Each run is
valid by L1.

| Run      | Receipt    | Label          | Neighbors seen         | Busy % of 4 / 12 | H (3 samples) | Rule D |
| -------- | ---------- | -------------- | ---------------------- | ---------------- | ------------- | ------ |
| ol3-r-13 | `0b8f88df` | alone          | none                   | 0 / 0            | 273, 272, 270 | counts |
| ol3-r-14 | `e4bc9d12` | with neighbors | `bench` on `4,12,5,13` | 2 / 3            | 272, 272, 272 | counts |
| ol3-r-15 | `35986c97` | with neighbors | `bench` on `4,12,5,13` | 0 / 0            | 273, 271, 272 | counts |
| ol3-r-16 | `b4ea5638` | alone          | none                   | 0 / 0            | 273, 271, 272 | counts |
| ol3-r-17 | `a2b7cbe4` | alone          | none                   | 0 / 0            | 272, 273, 271 | counts |
| ol3-r-18 | `f5c852d6` | alone          | none                   | 0 / 0            | 273, 272, 272 | counts |
| ol3-r-19 | `6a78ac5a` | alone          | none                   | 0 / 0            | 272, 271, 270 | counts |
| ol3-r-20 | `9c8761df` | alone          | none                   | 0 / 0            | 273, 272, 272 | counts |
| ol3-r-21 | `12bcdeb1` | alone          | none                   | 0 / 0            | 273, 271, 271 | counts |
| ol3-r-22 | `4ae60e8e` | alone          | none                   | 0 / 0            | 272, 271, 271 | counts |

- F_H = 270.6, from the first 10 valid runs of this repeat (stage 1: 270.9). Thus the limit
  of rule D is 303.0. No sample of H is above it. No run is disturbed, and no run is replaced.
- The busy share of CPUs 5, 7, 13 and 15 was 0 % in each run. The I/O pressure (some, avg60)
  was 0.0 to 3.8 %. `generator_event_loop_p99_ms` was 10.6 to 11.5 in each sample. In
  `ol3-r-17` to `ol3-r-21` the 1-minute load went up to 9.7 with no benchmark neighbor seen.

| Cell (30 samples that count) | F      | Fast | Slow | Between | Median | Min    | Max    |
| ---------------------------- | ------ | ---- | ---- | ------- | ------ | ------ | ------ |
| H `publish-no-subscriptions` | 270.6  | 30   | 0    | 0       | 271.7  | 269.7  | 273.3  |
| `publish-single-group`       | 2433.7 | 30   | 0    | 0       | 2446.6 | 2426.6 | 2469.0 |
| `publish-fanout`             | 9016.9 | 30   | 0    | 0       | 9098.9 | 6252.8 | 9201.8 |
| `publish-patterns-10000`     | 2428.4 | 30   | 0    | 0       | 2446.1 | 2422.9 | 2597.5 |
| P `publish-history-1000`     | 1974.1 | 30   | 0    | 0       | 1989.7 | 1971.8 | 2123.5 |

- **L3: not reproduced.** P has 30 of 30 fast, and each of the three cells has 0 slow
  samples. Stage 1 gave "no decision", so this is the second result. It is "not reproduced"
  also by the rule of the revision of 2026-12-22. F_H of stage 1 (270.9, limit 303.4) gives
  the same result.
- **The neighbor of `ol3-r-14`.** Its CPU time on the pair (`neighbor_usec`) was 3.0 s. Each
  of the four cells with a queue or history has its maximum of the repeat in repetition 3 of
  this run (2469, 9202, 2597 and 2123). H in that repetition was 272, so the neighbor probably
  started after the H sample. Rule D does not see this.
- **The other mode.** As in stage 1, L2 counts it as fast. Two samples of `publish-fanout`:
  `ol3-r-13` repetition 3 (6253, autoanalyze of `consumer_queues` at 869 ms, `reltuples` 0 to
  552) and `ol3-r-15` repetition 3 (6293, at 889 ms, `reltuples` 0 to 596). No other window
  had an autoanalyze of `consumer_queues`.
- **Time of the autoanalyze.** Each autoanalyze of `consumer_queues` in stage 1 and its repeat
  ended 67.5 to 67.9 s after `started_at` of the report: `ol3-r-05` 67.6 s, `ol3-r-11` 67.9 s,
  `ol3-r-13` 67.5 s and `ol3-r-15` 67.6 s. With `--only C5 --repetitions 3`, the window that
  is open at that time is `publish-fanout`, repetition 3, in 16 of 22 runs. In the runs with
  a neighbor, the windows move: in `ol3-r-05` that window was `publish-single-group`,
  repetition 3.
- **Frequency.** 3 of 20 runs that count, always in the window that is open about 67.6 s after
  the start. With the disturbed run `ol3-r-05`: 4 of 22 runs. Thus stage 1 does not test
  `publish-single-group` and `publish-patterns-10000` for H1. Only the forced pair tests
  them.
- **Probable cause, not proven.** The autovacuum launcher starts a worker for each database
  about once a minute (the default `autovacuum_naptime` of 1 minute, which the report does
  not record).

**The pair at the quota (09:40 to 09:56 UTC).** Arm N: `ol3-probe-q-none-1` to `-4`. Arm A:
`ol3-probe-q-analyze-1` to `-4`. Order N, A, A, N, N, A, A, N. All 8 runs were alone (no
neighbor seen, busy share of CPUs 4, 5, 7, 12, 13 and 15 0 %). All 8 runs are valid by L1.
Receipts: `21c7e7e6`, `4466ed07`, `da56d437`, `9c6a161b`, `a5a3ff2e`, `94a0e99b`, `512f80c1`
and `c6f7c191`, in the order of the runs.

- The quota is in effect. Each report has `cpu_quota` 0.5 on `6,14`. Each sample of the four
  cells with a queue or history has `cpu_quota_saturated`, at 98 % to 101 % of the quota. H
  (86 % to 88 %) does not have the flag.
- In arm A, `probe_analyze.started_ms` was 500.0 to 501.6, and no window had an autoanalyze.
  In the three queue cells, `reltuples` of `consumer_queues` after the window was 28 to 100
  (no quota: 192 to 368). In arm N it stayed 0.
- "Two modes" uses F of arm N of this pair (the rule of the branch): H 270.2,
  `publish-single-group` 3216.5, `publish-fanout` 10967.7, `publish-patterns-10000` 3193.4,
  P 2973.8.

| Cell                         | Median N | Median A | Ratio | Range N        | Range A        | Modes (N / A) | L5        |
| ---------------------------- | -------- | -------- | ----- | -------------- | -------------- | ------------- | --------- |
| H `publish-no-subscriptions` | 271.2    | 271.7    | 1.002 | 270 to 272     | 271 to 274     | one / one     | No switch |
| `publish-single-group`       | 3245.4   | 3262.6   | 1.005 | 3140 to 3315   | 3089 to 3401   | one / one     | No switch |
| `publish-fanout`             | 11132.5  | 11845.0  | 1.064 | 10850 to 12723 | 10991 to 12253 | one / one     | No switch |
| `publish-patterns-10000`     | 3212.5   | 3263.5   | 1.016 | 3158 to 3292   | 3133 to 3383   | one / one     | No switch |
| P `publish-history-1000`     | 3019.5   | 3179.4   | 1.053 | 2961 to 3156   | 2986 to 3297   | one / one     | No switch |

The scans of `consumer_queues` (12 samples for each arm and cell):

| Cell                     | Arm | Sequential scans | Index scans  | Queue indexes with scans                                            |
| ------------------------ | --- | ---------------- | ------------ | ------------------------------------------------------------------- |
| `publish-single-group`   | N   | 7500 to 8020     | 1490 to 1590 | `waiting` (12 of 12)                                                |
| `publish-single-group`   | A   | 4607 to 5189     | 4144 to 4545 | `last_assigned`, `last_confirmed`, `waiting` (12 of 12)             |
| `publish-fanout`         | N   | 8430 to 8951     | 1506 to 1755 | `waiting` (12 of 12)                                                |
| `publish-fanout`         | A   | 5546 to 8753     | 1546 to 4979 | `waiting` (11 of 12), with `last_assigned` and `last_confirmed` (1) |
| `publish-patterns-10000` | N   | 7547 to 7891     | 1499 to 1567 | `waiting` (11 of 12), 1 sample also with 4 other indexes            |
| `publish-patterns-10000` | A   | 4724 to 5112     | 4084 to 4500 | `last_assigned`, `last_confirmed`, `waiting` (12 of 12)             |

- At the quota the pair gives no switch in any cell (L5). Arm A is 5 % to 6 % higher in
  `publish-fanout` and P.
- In `publish-single-group` and `publish-patterns-10000`, arm A has the index scans of
  `last_assigned` and `last_confirmed` in 12 of 12 samples. It has fewer sequential scans, but
  the CPU for each event does not change. In `publish-fanout`, arm A keeps the scans of arm N
  in 11 of 12 samples.
- The pair tests only an analyze at 500 ms, with 28 to 100 rows in the queue. An analyze of a
  small queue can keep the sequential scans. No explain pass ran at the quota, so this record
  does not know the plans after that analyze.
- At the quota, the costs of the four cells with a queue or history are 1.2 to 1.5 times the
  costs with no quota (for example `publish-single-group` 3245 against 2447). The M5 values
  (0.83 and 1.24 ms) are of an older structure and are history only.

**Result of the branch "not reproduced".**

- `publish-fanout`: the pair with no quota shows a switch (L5, cause confirmed). Stage 1 shows
  the other mode in 3 of 20 runs that count, always in the window that is open about 67.6 s
  after the start. The cause is real and rare.
- `publish-single-group` and `publish-patterns-10000`: the pair with no quota gives no switch
  ("H1 not decided", ratios 1.16 and 1.15). The pair at the quota also gives no switch. In the
  20 runs that count of stage 1 and its repeat, of the three cells only `publish-single-group`
  had slow samples (3). All 3 were in runs with the `bench` neighbor on `5,13`. The switch of
  the M5 reports is not reproduced on this host and structure.
- For the next steps, see "OL3: revision of 2026-12-23, the branch for a mixed result".

**Runtime and use.** The 18 runs of this record ran from 09:21:26 to 09:56:24 UTC, serial on
`6,14`. Each report took 83 to 86 s. Observed use, from the reports:

| Resource | Configured limit                                                                      | Observed use                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| CPU      | database `6,14`, no quota (stage 1) or 0.5 CPU (the pair at the quota), runner 2 CPUs | database 21 % to 62 % of its 2 logical CPUs (stage 1), 98 % to 101 % of the quota (the cells with the flag); load generator 0.02 to 0.11 cores |
| RAM      | database 1 GiB, runner 2 GiB                                                          | database `memory_peak` 67 to 161 MiB                                                                                                           |
| Storage  | none                                                                                  | run database 13 to 34 MiB (`database_bytes`)                                                                                                   |
| Time     | 20 minutes for each run                                                               | 83 to 86 s for each report                                                                                                                     |
| I/O      | none                                                                                  | `io_write_bytes` of the database 11 to 226 MiB at the end of a sample                                                                          |

### OL3: options for the fix (2026-12-23)

**The cause, as measured.** Each measurement copies a seed in which `consumer_queues` was
analyzed while it was empty (`reltuples` 0). With these statistics, the queue statements of
the PL/pgSQL functions read the whole queue with sequential scans. These statements are the
consumer choice (lineage 0027), the confirmation, and the checks of closed connections (for
example lineage 0057, 0073 and 0179). Thus the cost of each event grows with the queue in the
window. An ANALYZE of `consumer_queues` in the window gives index plans. The plan after the
analyze depends on the statistics at that time, so there is not one fast mode. With no quota:

- `publish-fanout`: the analyze at 500 ms makes the cell 26 % to 32 % faster (2 levels).
  Autovacuum did that analyze in 3 of 20 runs that count, always in the window that is open
  about 67.6 s after the start.
- `publish-single-group` and `publish-patterns-10000`: the analyze at 500 ms makes the cell
  7 % to 19 % faster (4 levels). This is below the 1.25 of L5, so H1 is not decided for these
  cells. Stage 1 does not test them, because the autoanalyze came only in the window of
  `publish-fanout` (with one exception in a disturbed run).

At the quota (the condition of M5), the analyze at 500 ms gives no switch in any cell. The two
modes of `publish-single-group` and `publish-patterns-10000` in the M5 reports are not
reproduced.

**Production, not measured.** The same plans can occur in production when the queue was empty
at its last analyze. Until autovacuum analyzes it again, each event reads the whole queue.
With the PostgreSQL defaults (the project sets no autovacuum setting), autovacuum analyzes a
table after more than 50 changed rows plus 10 % of its rows. It starts a worker for each
database about once a minute.

| Option | Where   | Change                                                                                                                                                                        | Effect on the benchmark                                                                                                               | Effect on production                                                                                        | Risk                                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A      | Harness | Seed `consumer_queues` with the statistics of a queue with rows. Analyze it with rows, then remove the rows before the template is frozen.                                    | Not measured. Expected: each window starts with index plans. A change of `seedTemplate` gives a new seed version and a new reference. | None.                                                                                                       | The cells then measure the plans of the seeded statistics, not the state of a queue that was empty at its last analyze.                                                                                                                                                                                                                                                                    |
| B      | Harness | Run each capacity window with no autovacuum (the `no-autovacuum` probe as the default).                                                                                       | No window has the other mode (arm N: 1 mode in each cell).                                                                            | None.                                                                                                       | The cells measure only the sequential-scan plans. Production has them only until the next analyze.                                                                                                                                                                                                                                                                                         |
| C      | Product | Give the queue statements above a setting that makes the planner use an index, as RFC 0033 and OL1 did with `SET enable_sort = OFF` (for example `SET enable_seqscan = OFF`). | Not measured. Expected: each window has index plans from the start.                                                                   | Expected: a queue that was empty at its last analyze no longer reads the whole queue with sequential scans. | The statistics still choose the index (arm A had 4 levels with different indexes), so the cost can still change with the statistics. A setting applies to all statements of its function. Lineage 0057 is the large assignment function, for which A1 rejected a setting, so its statement must move to a small function, as in lineage 0150. The full set of statements is not yet known. |
| D      | None    | The "close" choice of the branch: close the item, and keep the `publish-fanout` switch as a known rare event.                                                                 | The rare fast sample of `publish-fanout` stays.                                                                                       | The sequential-scan plans stay until the next analyze.                                                      | D closes the item with "Done when" not met. In a full run another cell is in the window that is open about 67.6 s after the start, so a quick run can flag that cell or `publish-fanout`.                                                                                                                                                                                                  |

Other changes that were considered:

- **An autovacuum setting for `consumer_queues`, or an ANALYZE by the product.** Rejected: it
  changes when the analyze comes, not the plans after an analyze of an empty or small queue.
  In the pair at the quota, an analyze with 28 to 100 rows kept the cost.
- **`plan_cache_mode` on the functions.** Rejected: the plan probes did not run, because H1 is
  not rejected. No measurement ties the switch to the choice of a generic or a custom plan.
- **A rewrite of the statements, so that their only good plan reads an index.** Kept as a
  form of C: for a statement in lineage 0057, a rewrite in a small function is the same work.
  Not measured.

**Recommendation: C.** It removes the sequential scans of an empty-queue analyze in the
product and in the benchmark at the same time. The project already uses function settings for
the same kind of plan problem (RFC 0033, OL1). A and B hide the cause only in the benchmark. D
accepts the sequential scans in production. C is a recommendation, not a measured result.

**Before stage 4.** Stage 4 needs a revision before its run:

- L7 needs the median of the slow samples of A. Stage 1 has 3 slow samples, all in
  `publish-single-group` and all with a neighbor. The repeat has 0. Thus L7 cannot be
  calculated for `publish-fanout` and `publish-patterns-10000`, and in `publish-single-group`
  it would use only samples with a neighbor.
- L6 has no condition at the quota. A check at the quota needs a new rule.

**Next step: The developer decides where the fix goes.** Stage 4 and stage 5 wait for that
decision. Both run with no other benchmark container on sds-01.

### OL3: revision of 2026-12-23, the branch for a mixed result

The coordinator decided this revision on 2026-12-23, after the runs of the record above. It
changes no rule that judged a run of the record.

- **Change.** The branch "not reproduced" (revision of 2026-12-22) says: after "no switch" at
  the quota, record the result, run stage 5, and set `Next step: The developer decides: close
  the item, or keep it`. The result is mixed: `publish-fanout` has a switch, and the two other
  cells have no switch. The branch does not give a step for a mixed result. This revision
  gives it.
- **Stage 5 does not run now.** Reason: the revision of 2026-12-23 before the repeat of stage
  1 requires stage 5 with no other benchmark container, and its commit is the commit of the
  fix, or R when no fix changes the code. Stage 5 runs alone after the decision of the
  developer.
- **The decision.** The developer decides where the fix goes, with the options above. Option D
  is the "close" choice of the branch. D closes the item with "Done when" not met.

### OL3: decision, option A, and the revision of stage 4 (2026-12-23)

The coordinator decided this on 2026-12-23, before any run of stage 4. The developer asked
the agents to move forward with no decision gate. This section replaces the next step of
"OL3: revision of 2026-12-23, the branch for a mixed result".

**Decision: option A, in the harness.** The two modes are an artifact of the benchmark. The
seed freezes the statistics of an empty `consumer_queues`. The plans change when autovacuum
analyzes the queue, at about 67.6 s after the start of a run. Thus the fix of the benchmark
goes in the harness: each seed with live consumers and no queue rows gets the statistics of
a queue with rows. Each window is then expected to start with the plans of a queue with work
(not shown: see "OL3: revision of 2026-12-23, before the smoke of option A").

The product question stays open in its own item ("Queue plans after an empty analyze",
`docs/backlog/2-important/36-queue-plans-after-empty-analyze.md`), with option C as its
candidate, not measured.

**The change (B).**

- In each seed with live consumers and no queue rows, `seedTemplate` writes 1000 rows for
  each group into `consumer_queues`, as a window writes them: assigned to the live consumers
  in turn, and confirmed, not finalized. The triggers are off, as in the rest of the seed.
- Then it analyzes `consumer_queues`, removes the rows, and vacuums the table. VACUUM sets
  `reltuples` and `relpages` to 0, and keeps the column statistics of the analyze.
  `pg_restore_relation_stats` (PostgreSQL 18) then sets the `reltuples` and `relpages` of the
  analyze again.
- The seed checks that the queue has 0 rows, that `reltuples` is above 0, and that `pg_stats`
  has rows for `consumer_queues`.
- The text of `seedTemplate` changes, so `seedVersion` changes, and the first run at B builds
  new seeds in the volume of `6,14`. The seeds of the commit before B stay.
- The seeds with queue rows (`publish-history-*`, P) and the seed with no group (H) get no
  change of their content.

**Stage 4, revised.** A is the commit before B on `main`. B is the commit of the change.
Each side runs from a clean detached worktree at its commit, with `.agents` linked to the
`.agents` of the main tree. All runs are alone on sds-01 (no other container with the label
`eventlog.qa.run`), on `6,14` with no quota. No arm at the quota: the decision is about the
seed, and the quota does not change the seed. `C5`, `B` and `A` are the variables of the
revision of 2026-12-22.

| Step                     | Command                                                                                                                                   | Runs | Order                        |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------------------------- |
| Smoke at B, not measured | `$S ol3-smoke-seed --profile quick --only $C5 --writers 1 --repetitions 1 --explain $A`                                                   | 1    | first                        |
| A/B at 1 writer          | `$S ol3-ab-a-K $B $A` at A, `$S ol3-ab-b-K $B $A` at B                                                                                    | 5+5  | A, B, B, A, A, B, B, A, A, B |
| A/B, quick (1 and 4)     | `$S ol3-abq-a-K --profile quick --only $C5 $A` at A, `$S ol3-abq-b-K --profile quick --only $C5 $A` at B                                  | 2+2  | A, B, B, A                   |
| The H1 pair at B         | `$S ol3-b-none-K $B --probe no-autovacuum $A` and `$S ol3-b-analyze-K $B --probe no-autovacuum --autoanalyze-offset-ms 500 $A`, both at B | 2+2  | N, A, A, N                   |

- **Smoke.** It builds the new seeds. It passes when the report is `complete`, the label is
  `reserved`, and `reltuples` of `consumer_queues` before the window is above 0 in each of the
  three queue cells. A smoke that fails stops stage 4.
- **Plans in the smoke.** The queue is empty at the start of each window, so the first plans
  of a session see 0 pages. A cached plan can keep the sequential scans until an ANALYZE. Thus
  the record gives the plan shapes of the consumer choice and the confirmation in the explain
  pass. When the consumer choice reads `consumer_queues` with a sequential scan in each
  sample of the three queue cells, A does not change the plans: stop before the A/B, and
  record it.
- **The pair at B.** Stage 1 shows the autoanalyze in only 3 of 20 runs. Thus 5 runs of B can
  have no window with an analyze. The pair forces the analyze, so it tests the plans after an
  analyze at B.
- **Replacement.** L1 of the revision of 2026-12-22 applies, and rule D with F_H of the runs
  of A. L1 and D together replace at most 3 runs in stage 4. At the fourth, stop.

| ID  | Rule                                                                                                                                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L6  | No change. F and the fast samples of A use L2 on the 15 samples of A in each cell.                                                                                                                                                                                                                                                  |
| L7  | Replaced. B is removed when, in a queue cell at 1 or 4 writers, its median is above 1.12 times the median of A. Reason: A has no slow samples in stage 1 and its repeat, so "the median of the slow samples of A" does not exist. The usual mode of A is the mode of the frozen empty seed, so B must not cost more than that mode. |
| L9  | New, the controls. In H and P, the ratio of the medians of B and A at 1 writer is below 1.12. Otherwise the comparison is not valid (the host or the seed of the controls changed): run the A/B one more time. A second failure stops stage 4.                                                                                      |
| L10 | New, one mode at B. In the pair at B, each of the three queue cells has the result "no switch" of L5 (the ratio of the medians below 1.12, with "two modes" from F of arm N). A "switch" or "no decision" in a queue cell removes B.                                                                                                |

- **B is accepted** when L7 does not remove it, L9 holds, and L10 gives "no switch" in each
  of the three queue cells. L6 then tells whether B is also cheaper, or equally fit.
- **Stage 5** runs alone at B when B is accepted (L8 does not change). It needs the new
  reference of B, because the seeds changed. When B is removed, stage 5 does not run, and the
  item stops for a new decision.

**Estimate (RFC 0064).** Stage 4: 23 runs, about 85 s each at 1 writer (this record) and
unknown for the quick runs with 4 writers, about 40 minutes serial. The new seeds: unknown,
built once. Stage 5: about 20 minutes (revision of 2026-12-22). `make format`, `make lint`
and `make check`: about 15 minutes (RFC 0061). AI work: 300k to 500k tokens for the cycle.

### OL3: revision of 2026-12-23, before the smoke of option A

The coordinator decided this revision on 2026-12-23, after a review of `b8049b4` and
`acf1432`, and before any run of stage 4. It replaces "The change (B)" and "Stage 4, revised"
of "OL3: decision, option A, and the revision of stage 4". No run used the text that it
replaces.

**Authority and reason.** The developer wrote in the session on 2026-12-23: "if you have
failed in your process and see how to resolve it best, then we should ofc move forward and do
that, right?". The coordinator took this as the authority to decide the fix. A, and not C,
because A fixes the benchmark: the switch comes from the frozen seed, and a harness change
does not change the product. C changes the product, so it continues in item 36, with its own
RFC and measurement.

**Main and the branch.** `acf1432` changed the seeds of 14 workloads for each item before
stage 4 accepted it. `68c712b` took it off `main`. The change is now on the branch
`ol3-option-a2` (worktree `/home/erik/Development/eventlog-ol3-a2`). It goes to `main` only
after stage 4 accepts it.

**Why `acf1432` did not do it.** The planner reads the real number of pages of a table.
VACUUM after the removal truncated the heap to 0 pages, so the first plan estimated 1 row and
read the queue with sequential scans, as at A. A try on a temporary local PostgreSQL 18.6
container (`consumers` and `consumer_queues` of lineage 0017 and 0026 with their 30 indexes,
2 live consumers, the consumer choice of lineage 0027 as a prepared statement, custom and
generic plans):

| Seed                                  | relpages / reltuples / pages | `SELECT *` estimate | Consumer choice                                                                           |
| ------------------------------------- | ---------------------------- | ------------------- | ----------------------------------------------------------------------------------------- |
| A, analyzed while empty               | 0 / 0 / 0                    | 1 row               | Seq Scan of `consumer_queues` (3)                                                         |
| `acf1432`, empty                      | 16 / 1000 / 0                | 1 row               | Seq Scan of `consumer_queues` (3)                                                         |
| `acf1432`, 300 rows added             | 16 / 1000 / 5                | 312 rows            | Index Only Scans: `unconfirmed_consumer`, `last_assigned` and `last_confirmed` (backward) |
| VACUUM with TRUNCATE FALSE            | 16 / 1000 / 16               | 1000 rows           | Index Only Scans: `unconfirmed_consumer`, `last_assigned` and `last_confirmed` (backward) |
| Its copy (CREATE DATABASE … TEMPLATE) | 16 / 1000 / 16               | 1000 rows           | Index Only Scans, the same                                                                |

In a PL/pgSQL function, a cached plan stays until an invalidation, for example an ANALYZE.
Thus with `acf1432` a window probably keeps the sequential scans that it plans at its start.
This is an inference, not measured.

**The change (B), on the branch.**

- `queueStatisticsRows` (`qa/capacity-core.js`) gives 1000 rows for each group to a seed
  with live consumers and no queue rows, otherwise 0. These are 14 workloads:
  `lifecycle-churn-100000`, `publish-churn-1000`, `publish-churn-100000`,
  `publish-distinct-groups`, `publish-fanout`, `publish-large-body`, `publish-patterns-100`,
  `publish-patterns-1000`, `publish-patterns-10000`, `publish-single-group`,
  `recover-crash-socket`, `recover-crash-terminate`, `recover-quiet-group-socket` and
  `recover-quiet-group-terminate` (all profiles). H, P and `publish-unassigned` keep the
  content of their seeds.
- `seedTemplate` writes the rows as a window writes them: event IDs from `uuidv7` in order,
  the same events in each group (each group has its own events when each group has its own
  aggregate), assigned to the live consumers in turn, and confirmed. The triggers are off.
- Then it analyzes the queue, removes the rows, and runs `VACUUM (FREEZE, TRUNCATE FALSE)`.
  The empty pages stay. `pg_restore_relation_stats` sets the `relpages` and `reltuples` of the
  ANALYZE again for the table and for each of its indexes.
- The seed asserts: 0 rows, rows in `pg_stats`, the table has pages and `reltuples` above 0,
  and the sizes of the table and each index are those of the ANALYZE.
- The test (`node --test qa/capacity-core.test.js`) asserts the full list of the 14
  workloads, and 0 rows for H, P and `publish-unassigned`.
- The text of `seedTemplate` changes, so `seedVersion` changes. The first run at B builds the
  new seeds of all cells in the volume of `6,14`. Each reference with one of the 14 workloads
  needs a new reference after the merge. Stage 5 gives the new reference of C5.
- The SQL of the branch, read from `qa/capacity.js`, ran on the temporary container: 1000
  rows gave `relpages` 16 and `reltuples` 1000. After the change, the table had 0 rows, 16
  pages, 13 rows in `pg_stats`, and the sizes of the ANALYZE. A copy with `CREATE DATABASE …
  TEMPLATE` kept them, and the consumer choice in the copy used the Index Only Scans.

**Expected, not shown.** Each window is expected to start with the plans of a queue with
work. The smoke on sds-01 shows it or not. The local try is not the workload.

**Limits.**

- A vacuum in a window can truncate the empty pages at the end of the table, so the
  estimates fall. Autovacuum starts a vacuum after more than 1000 inserted rows plus 20 % of
  `reltuples` (PostgreSQL defaults). The smoke records `autovacuum_count` of
  `consumer_queues` in each window. A window with a vacuum and sequential scans in its plans
  is a failure of the smoke.
- No arm at the quota. The quota is the condition of M5, and stage 4 does not test it. The
  revision does not claim a result at the quota.

**Stage 4, in this order.** A is `68c712b`, the parent of the branch. B is `3f8da81`, the
commit of the branch. Each side runs from a clean detached worktree at its commit, with its own
`node_modules` and `.agents` linked to the `.agents` of the main tree. All runs on `6,14`
with no quota, with no other container with the label `eventlog.qa.run` on the host. `C5`,
`B` and `A` are the variables of the revision of 2026-12-22.

| Step                       | Command                                                                                                                                   | Runs | Order                        | Runs when             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------------------------- | --------------------- |
| 1 Smoke at B, not measured | `$S ol3-smoke-seed --profile quick --only $C5 --writers 1 --repetitions 1 --explain $A`                                                   | 1    | first                        | always                |
| 2 The H1 pair at B (L10)   | `$S ol3-b-none-K $B --probe no-autovacuum $A` and `$S ol3-b-analyze-K $B --probe no-autovacuum --autoanalyze-offset-ms 500 $A`, both at B | 4+4  | N, A, A, N, N, A, A, N       | the smoke passes      |
| 3 A/B at 1 writer          | `$S ol3-ab-a-K $B $A` at A, `$S ol3-ab-b-K $B $A` at B                                                                                    | 5+5  | A, B, B, A, A, B, B, A, A, B | L10 gives "no switch" |
| 4 A/B, quick (1 and 4)     | `$S ol3-abq-a-K --profile quick --only $C5 $A` at A, `$S ol3-abq-b-K --profile quick --only $C5 $A` at B                                  | 2+2  | A, B, B, A                   | after step 3          |

**The smoke.** It passes when the report is `complete`, the label is `reserved`, and each of
the three queue cells has index plans. A cell has index plans when both:

- `consumer_queues_last_assigned` and `consumer_queues_last_confirmed` have index scans in
  the window (`diagnostics.indexes`), and the explain pass shows `Index Only Scan` of them in
  the consumer choice;
- the sequential scans of `consumer_queues` are below the lowest of arm N of stage 3 for that
  cell: 17,988 (`publish-single-group`), 25,551 (`publish-fanout`) and 17,954
  (`publish-patterns-10000`). In arm N, each of the 72 samples used only the index
  `waiting`, except one sample of `publish-fanout`.

The smoke also records `reltuples` and `relpages` of `consumer_queues` before the window, and
its `autovacuum_count`. When one queue cell or more has no index plans, B fails: stage 4
stops, the record gives the plans and the scans of each cell, and the item stops for a new
decision. A mixed result (index plans in some cells only) is also a failure.

**Replacement.** L1 of the revision of 2026-12-22 applies, and rule D with F_H of the runs of
A. A run with the receipt label "with neighbors" does not count: replace it. L1, D and the
label together replace at most 3 runs in stage 4. At the fourth, stop.

| ID  | Rule                                                                                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L6  | No change. F and the fast samples of A use L2 on the 15 samples of A in each cell.                                                                                                                                                                                                  |
| L7  | Replaced. At 1 writer: B is removed when, in a queue cell, its median is above 1.12 times the median of A. At 4 writers (2 samples for each side): B is removed only when both samples of B are above both samples of A and the ratio of the medians is above 1.12.                 |
| L9  | The controls. In H and P, the ratio of the medians of B and A is below 1.03 at 1 writer and at 4 writers. Otherwise the comparison is not valid: run steps 3 and 4 one more time. A second failure stops stage 4.                                                                   |
| L10 | One mode at B, from the pair of step 2 (12 samples for each arm). Each queue cell must give "no switch" of L5: the ratio of the medians below 1.12, and no arm with two modes (F of arm N). A ratio from 1.12 to 1.25, a "switch" or a "no decision" removes B. There is no repeat. |

- **Reason for L7.** A has no slow samples in stage 1 and its repeat, so "the median of the
  slow samples of A" does not exist. The usual mode of A is the mode of the frozen empty seed.
  B must not cost more than that mode.
- **Reason for L9.** B does not change the content of the seeds of H and P. Stage 1 alone
  gave a spread below 1.5 % in each cell. 1.03 is twice that.
- **B is accepted** when the smoke passes, L10 gives "no switch" in each of the three queue
  cells, L7 does not remove B, and L9 holds. L6 then tells whether B is also cheaper, or
  equally fit. Then B goes to `main`, and stage 5 runs alone at the commit on `main` (L8 does
  not change).
- When B is removed, stage 5 does not run, B stays on the branch, and the item stops for a
  new decision.

**Estimate (RFC 0064).** Stage 4: 23 runs at most (1 + 8 + 10 + 4), about 85 s each at 1
writer (the record of the repeat of stage 1), and unknown for the quick runs with 4 writers:
about 40 minutes serial. The new seeds: unknown, built once in the smoke. Stage 5: about 20
minutes. `make format`, `make lint` and `make check` on the branch: about 16 minutes
(measured on 2026-12-23: 75 s, 186 s and 714 s). AI work: 300k to 500k tokens for the cycle.

### OL3: result of stage 4, option A (2026-12-23)

All runs: sds-01, database on `6,14` in `bench.slice` with no quota and 1 GiB, `--max-load 12`,
the commands and the order of "OL3: revision of 2026-12-23, before the smoke of option A". A
is `68c712b`, B is `3f8da81` (branch `ol3-option-a2`). 23 runs from 11:41 to 12:25 UTC, serial.
Each run has the receipt label `alone`, no neighbor seen, and the busy share of CPUs 4, 5,
7, 12, 13 and 15 at 0 %. Each run is valid by L1. No run is replaced. CPU values are the
database CPU for each event, in µs.

**Smoke (`ol3-smoke-seed`, receipt `f6a08eef`): passed.** The report is `complete`, the label
`reserved`. The new seeds (`seed_version` `b2b72539`) took 0.05 to 3.9 s each to build.

| Cell                     | `reltuples` / `relpages` before | Sequential scans (limit) | Index scans of `last_assigned` / `last_confirmed` | Consumer choice in the explain pass                 |
| ------------------------ | ------------------------------- | ------------------------ | ------------------------------------------------- | --------------------------------------------------- |
| `publish-single-group`   | 1000 / 16                       | 0 (17,988)               | 4250 / 4250                                       | `... Result > Limit > Index Only Scan Backward ...` |
| `publish-fanout`         | 4000 / 62                       | 0 (25,551)               | 7792 / 7792                                       | `... Result > Limit > Index Only Scan Backward ...` |
| `publish-patterns-10000` | 1000 / 16                       | 0 (17,954)               | 4278 / 4278                                       | `... Result > Limit > Index Only Scan Backward ...` |

No window had an autovacuum or an autoanalyze of `consumer_queues`. The confirmation used
`LockRows > Index Scan using consumer_queues_pkey`.

**The pair at B (L10): no switch in each cell.** `ol3-b-none-1` to `-4` and
`ol3-b-analyze-1` to `-4` (receipts `3713af8a`, `ddf6003c`, `53f0eab6`, `6d5a4326`,
`21845bf7`, `8cb33266`, `166d9b3b`, `d0ee7c6c`), order N, A, A, N, N, A, A, N.

| Cell                         | Median N | Median A | Ratio | Modes (N / A) | L5        |
| ---------------------------- | -------- | -------- | ----- | ------------- | --------- |
| H `publish-no-subscriptions` | 268.8    | 268.8    | 1.000 | one / one     | No switch |
| `publish-single-group`       | 1952.2   | 1953.7   | 1.001 | one / one     | No switch |
| `publish-fanout`             | 6062.9   | 6091.5   | 1.005 | one / one     | No switch |
| `publish-patterns-10000`     | 1952.1   | 1952.7   | 1.000 | one / one     | No switch |
| P `publish-history-1000`     | 1955.9   | 1959.5   | 1.002 | one / one     | No switch |

At B, the analyze at 500 ms no longer changes the cost. In stage 3 (A, the same pair), the
ratios were 1.163, 1.465 and 1.147.

**The A/B.** `ol3-ab-a-1` to `-5` and `ol3-ab-b-1` to `-5` at 1 writer (receipts `1afdf697`,
`931a2216`, `a5050cdc`, `81f4f9a9`, `d108d43a`, `fef7cb07`, `9f96d90a`, `79a326fa`,
`07394c47`, `8af7324c`), and the quick runs `ol3-abq-a-1`, `ol3-abq-b-1`, `ol3-abq-b-2` and
`ol3-abq-a-2` (receipts `f6380c79`, `97771248`, `107507ad`, `1aab8121`). Rule D: F_H of A is
267.1, and no H sample of A or B is above 299.1.

| Cell                         | 1 writer: median A | Median B | B / A | p25–p75 of the fast samples of A | Slow samples of B | 4 writers: A | B          | B / A |
| ---------------------------- | ------------------ | -------- | ----- | -------------------------------- | ----------------- | ------------ | ---------- | ----- |
| H `publish-no-subscriptions` | 267.8              | 268.4    | 1.002 | 1.3                              | 0                 | 390, 390     | 391, 392   | 1.004 |
| `publish-single-group`       | 2423.3             | 1951.6   | 0.805 | 4.4                              | 0                 | 4075, 4083   | 2741, 3559 | 0.772 |
| `publish-fanout`             | 9080.7             | 6080.2   | 0.670 | 34.6                             | 0                 | 10309, 10512 | 7305, 7249 | 0.699 |
| `publish-patterns-10000`     | 2421.9             | 1947.2   | 0.804 | 7.9                              | 0                 | 4089, 4089   | 2740, 2738 | 0.670 |
| P `publish-history-1000`     | 1985.1             | 1981.9   | 0.998 | 5.8                              | 0                 | 2744, 2735   | 2740, 2729 | 0.998 |

- **L7:** B is not removed. Each median of B is below the median of A.
- **L9:** valid. H 1.002 and 1.004, P 0.998 and 0.998, all below 1.03.
- **L6:** B is better in the three queue cells: each difference of the medians is far above
  the p25–p75 of the fast samples of A, and B has 0 slow samples. In H and P, A and B are
  equally fit.
- **The other mode at A.** `ol3-ab-a-2`, `publish-fanout`, repetition 3: 7865, with an
  autoanalyze of `consumer_queues` at 3843 ms in the window. No window of B had an
  autoanalyze of `consumer_queues`.
- The spread of B in each queue cell at 1 writer: 1.1 % (`publish-single-group`), 0.8 %
  (`publish-fanout`), 1.4 % (`publish-patterns-10000`). Correction (2026-12-23): 1.0 % and
  1.3 %, not 1.1 % and 1.4 % ("OL3: revision of 2026-12-23, item 9 open again", correction 2).

**Result: B is accepted.** The smoke passed, L10 gives "no switch" in each queue cell, L7
does not remove B, and L9 holds. The cells now cost the level of an analyzed queue (about
20 % and 33 % below A) from the first event of each window.

Correction (2026-12-23): in `ol3-abq-b-2`, the two samples of `publish-single-group` started
with lost statistics (autovacuum processed the template). "From the first event of each
window" is not true for them, and the ratio at 4 writers includes one of them ("OL3:
revision of 2026-12-23, item 9 open again", correction 1).

**Next.** B goes to `main`. Then stage 5 runs alone at the commit on `main`, with a new
reference, because the seeds changed (L8 does not change).

**Runtime and use.** 23 reports, 34 to 88 s each. Database `memory_peak` 68 to 337 MiB,
`database_bytes` 15 to 40 MiB, the database used 23 % to 77 % of its 2 logical CPUs.

### OL3: result of stage 5, and the end of the item (2026-12-23)

B is on `main` as `be607c8` (a cherry-pick of `3f8da81`). Stage 5 ran alone on sds-01 at
`be607c8`, from a clean detached worktree with its own `node_modules`, on `6,14` in
`bench.slice` with no quota, from 13:28 to 13:37 local time (correction, 2026-12-23: 12:28 to
12:37 UTC). Each run has the receipt label
`alone`, no neighbor seen, and is valid by L1. The reports use the seeds of version
`b2b72539`, the same as the smoke of stage 4.

| Run                        | Receipt    | Command                                                                   |
| -------------------------- | ---------- | ------------------------------------------------------------------------- |
| `ol3-reference-2026-12-23` | `491c8ddd` | `$S ol3-reference-2026-12-23 --profile capacity --only $C5 $A`            |
| `ol3-quick-1`              | `33b189cf` | `$S ol3-quick-1 --profile quick --only $C5 $A`, then `make bench-compare` |
| `ol3-quick-2`              | `f41bfa50` | the same                                                                  |
| `ol3-quick-3`              | `22de7424` | the same                                                                  |

**L8: passed.** Each `make bench-compare` against the reference, with the default margin of
25 %: "10 cells compared at a 25 % margin, 0 flagged, 0 with a rate or a cpu/event that is
not valid". No quick run was disturbed (H has no CPU flag).

| Cell (CPU for each event, µs) | Reference, 1 writer | Quick, 1 writer  | Reference, 4 writers | Quick, 4 writers |
| ----------------------------- | ------------------- | ---------------- | -------------------- | ---------------- |
| H `publish-no-subscriptions`  | 269, 269, 268       | 269, 269, 269    | 388, 389, 393        | 391, 391, 390    |
| `publish-single-group`        | 1956, 1950, 1991    | 1941, 1952, 1950 | 2750, 2732, 2764     | 2755, 2746, 2717 |
| `publish-fanout`              | 6078, 6180, 6148    | 6078, 6100, 6069 | 7354, 7224, 7453     | 7324, 7311, 7282 |
| `publish-patterns-10000`      | 1963, 1948, 1955    | 1951, 1951, 1945 | 2737, 2779, 2762     | 2736, 2739, 2727 |
| P `publish-history-1000`      | 1989, 2016, 2008    | 1980, 1986, 1983 | 2726, 2741, 2787     | 2739, 2728, 2688 |

Each quick sample is at most 0.6 % above the median of the reference in its cell.

**Done.** OL3 records what switched between the two modes: the seeds froze the statistics
of an empty `consumer_queues`, so the queue statements read the whole queue with sequential
scans until autovacuum analyzed the queue, at about 67.6 s after the start of a run. With
option A (`be607c8`), the seeds keep the pages and the statistics of a queue with work. The
three cells have one mode, and three quick runs flag none of them. The product question
continues in item 36. Each reference with one of the 14 workloads of option A needs a new
reference ("OL3: revision of 2026-12-23, before the smoke of option A").

Correction (2026-12-23): not done. Autovacuum removes the statistics from the templates after
their build, so "one mode" holds only for seeds that are a few minutes old, and `Done when` was
not true. Option A reseeded 16 workloads, not 14. Item 9 is open again ("OL3: revision of
2026-12-23, item 9 open again", correction 3).

**Runtime.** The reference report took 274 s, each quick report 64 to 65 s, serial.

### OL3: check of option A on other reseeded workloads (2026-12-23)

The coordinator set this rule on 2026-12-23, before any run of the check. Issue #27, item 9.
No rule of this section changes after a run.

**Question.** Does option A (`be607c8`) make some of the reseeded workloads slower? Stage 4
measured only 3 of the 14 workloads of `queueStatisticsRows`. In the other workloads, a
window can write other queue rows than the seed: lifecycle rows are finalized, a churn group
has many offline consumers, and a recover window holds and recovers work. RFC 0065 has a
lead: with the seeds of B, `lifecycle-independent` had `K` 405.2/s at 4 writers, against
471.3/s at 16 writers before, and the CPU for each event at 16 writers went from 3,772 to
4,657 µs.

**Findings before the run.**

- `queueStatisticsRows` also gives 1000 rows for each group to the opt-in workloads
  `lifecycle-independent` and `publish-paced`. The test of the 14 workloads reads the
  profiles with no opt-in workloads, so it does not show them. Option A thus reseeds 16
  workloads.
- The recover cells do not have a CPU for each event. Their measurement has the kind
  `recovery`, 1 writer only, and the finalized rates before and after the end of the
  consumer (`qa/capacity.js`). The rule below cannot judge them.
- `publish-paced` needs `--jobs`, and with `--jobs` the harness restarts the database around
  each measurement. That changes the conditions of the controls too.

**Cells.**

| Cell                         | Role    | Reason                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lifecycle-independent`      | Checked | The lead of RFC 0065. Opt-in, reseeded by option A. Its seed has 16 groups with 1000 rows each, and a window with 1 or 4 writers writes rows only in the groups of its writers.                                                                                                           |
| `lifecycle-churn-100000`     | Checked | One of the 14. A lifecycle window confirms and finalizes each event, but the seed rows are confirmed and not finalized. The group also has 100,000 offline consumers. It is a "lifecycle or churn" cell with a CPU for each event at 1 and 4 writers, which a recover cell does not have. |
| H `publish-no-subscriptions` | Control | Option A does not change its seed.                                                                                                                                                                                                                                                        |
| P `publish-history-1000`     | Control | Option A does not change its seed.                                                                                                                                                                                                                                                        |

**Commits.** A = `68c712b` (no option A). B = `be607c8` (option A). B also has 9 other commits
after A (`qa/environment.js`, latency, idle-commit, and documents). The controls H and P are
the guard against a change of the harness or of the host.

**Runs.** Order A, B, B, A, serial, each run alone on sds-01, from a clean detached worktree
at its commit with its own `node_modules` and `.agents` linked to the `.agents` of the main
tree:

```sh
node .agents/qa/swarm.js bench <name> --profile quick \
  --only lifecycle-independent,lifecycle-churn-100000,publish-no-subscriptions,publish-history-1000 \
  --repetitions 3 --cpuset 4,12 --cgroup-parent bench.slice --max-load 8
```

| Order | Name          | Side |
| ----- | ------------- | ---- |
| 1     | `ol3-chk-a-1` | A    |
| 2     | `ol3-chk-b-1` | B    |
| 3     | `ol3-chk-b-2` | B    |
| 4     | `ol3-chk-a-2` | A    |

- The quick profile gives 1 and 4 writers. A has no `--cache` support, so it uses the volume
  with no suffix. B gets the volume `cpu-4_12` from the adapter. The first run of each side
  can build seeds. The seeds are built before the windows.
- No `--runner-cpuset`: these runs are not a reference (SOP 0019, rule 9).
- **Samples.** The metric is `database_cpu_usec_per_event`. `lifecycle-independent` has
  `repetitions: 1`, and the harness skips each repetition above it (also at A). Thus it has
  1 sample for each writer count in each run: A has 2 samples, each B run has 1.
  `lifecycle-churn-100000`, H and P have 3 samples for each writer count in each run: A has
  6, each B run has 3.
- **Valid run.** A run is valid when its receipt label is `alone`, its report status is
  `complete`, and its report has no problem. A run that is not valid is replaced by a new run
  of the same side at the same position. At most 2 replacements. At the third, the check
  stops and the record gives the reason.

**Rule.** The percentiles use the nearest rank, as `percentiles` of `qa/capacity-core.js`.
For each checked cell and each writer count (1 and 4):

- **The controls.** At this writer count, H and P are within 3 % between A and B: the median
  of the 6 samples of B (both B runs) divided by the median of the 6 samples of A (both A
  runs) is from 0.97 to 1.03, in H and in P.
- **B slower** at this writer count when, in each of the two B runs, the median of the
  samples of that run is above the p75 of the samples of A (both A runs together), and the
  controls hold. With 2 samples of A, the p75 is the larger sample.
- Otherwise: **equally fit or better** at this writer count.

A cell is **B slower** when it is B slower at 1 writer or at 4 writers. Otherwise it is
**equally fit or better**. When the controls do not hold at a writer count, the result
"equally fit or better" there comes from the rule, not from a measurement: the record then
says that the controls do not hold.

**Action.** When a cell is B slower, the decision is: narrow `queueStatisticsRows` to the
cells that stage 4 measured (`publish-single-group`, `publish-fanout` and
`publish-patterns-10000`), and make a new reference. The record gives this as the action.
This check does not do it.

**Limits.**

- A list of workloads that are not all independent allows at most 4 writers. The lead of
  RFC 0065 is at 4 to 16 writers. Thus "equally fit" at 1 and 4 writers does not clear the
  lead at 8 and 16 writers.
- 2 runs for each side, and 1 sample for each run in `lifecycle-independent`. A small
  difference is not found.

**Estimate (RFC 0064).** 4 runs, unknown time for each run (the seeds of
`lifecycle-churn-100000` and of `lifecycle-independent` can be built in the first run of
each side). AI work: about 150k tokens.

### OL3: result of the check of option A on other reseeded workloads (2026-12-23)

All runs: sds-01, database on `4,12` in `bench.slice` with no quota and 1 GiB, `--max-load 8`,
the command and the order of "OL3: check of option A on other reseeded workloads". 4 runs
from 19:56 to 20:10 UTC, serial. Each receipt has the label `alone` and no neighbor seen.
Each report has the status `complete`, the isolation `reserved`, and no problem. No run is
replaced. CPU values are the database CPU for each event, in µs.

| Order | Run           | Commit    | Receipt    | Seeds      |
| ----- | ------------- | --------- | ---------- | ---------- |
| 1     | `ol3-chk-a-1` | `68c712b` | `d476c142` | `346f8dfc` |
| 2     | `ol3-chk-b-1` | `be607c8` | `6c9c7a99` | `b2b72539` |
| 3     | `ol3-chk-b-2` | `be607c8` | `24a4accc` | `b2b72539` |
| 4     | `ol3-chk-a-2` | `68c712b` | `b903f012` | `346f8dfc` |

- **Volume.** `68c712b` already reads `--cache` (commit `635002e`). Thus the adapter gave
  both sides the volume `eventlog-bench-0355b3506048-cpu-4_12`, not the volume with no
  suffix for A. The seed names have the seed version, so A and B use their own seeds in
  that volume. The runs are serial, so they do not share the volume at the same time.
  Correction (2026-12-23): each start removed the templates of the other side, so the first
  run of each side after a change built its seeds again. No checked sample had lost
  statistics, so the result does not change ("OL3: revision of 2026-12-23, item 9 open
  again", correction 4).
- **Load gate.** The first start of `ol3-chk-b-1` was refused before the transfer: the
  1-minute load was 8.5, after the end of `ol3-chk-a-1`. No run started. The next start,
  at a load of 5.0 with the host 97 % idle, ran.

**The controls hold.** Median of the 6 samples of B divided by the median of the 6 samples
of A:

| Control                      | 1 writer: A | B      | B / A | 4 writers: A | B      | B / A |
| ---------------------------- | ----------- | ------ | ----- | ------------ | ------ | ----- |
| H `publish-no-subscriptions` | 268.1       | 268.7  | 1.002 | 384.9        | 386.2  | 1.003 |
| P `publish-history-1000`     | 1937.1      | 1942.6 | 1.003 | 2692.5       | 2694.6 | 1.001 |

**The checked cells.**

| Cell                     | Writers | Samples of A (run 1 / run 4)                    | p75 of A | Samples of B (run 2 / run 3)                    | Median of each B run | B / A (medians) | Result                |
| ------------------------ | ------- | ----------------------------------------------- | -------- | ----------------------------------------------- | -------------------- | --------------- | --------------------- |
| `lifecycle-independent`  | 1       | 2639.8 / 2671.8                                 | 2671.8   | 2915.2 / 2946.2                                 | 2915.2, 2946.2       | 1.104           | B slower              |
| `lifecycle-independent`  | 4       | 4212.5 / 4199.2                                 | 4212.5   | 4355.4 / 4338.2                                 | 4355.4, 4338.2       | 1.033           | B slower              |
| `lifecycle-churn-100000` | 1       | 2499.1, 2497.8, 2496.2 / 2493.9, 2499.3, 2498.7 | 2499.1   | 2211.4, 2219.2, 2202.9 / 2216.9, 2208.5, 2207.0 | 2211.4, 2208.5       | 0.884           | Equally fit or better |
| `lifecycle-churn-100000` | 4       | 3690.5, 3693.9, 3704.8 / 3709.1, 3694.3, 3696.3 | 3704.8   | 3258.1, 3250.2, 3254.7 / 3253.7, 3243.5, 3252.8 | 3254.7, 3252.8       | 0.880           | Equally fit or better |

- With 2 samples of A in `lifecycle-independent`, the p75 is the larger sample (the rule).
- **Facts of the windows** (repetition 1, `consumer_queues`), not a part of the rule:
  - `lifecycle-independent` at A: 11,500 to 17,209 sequential scans, `reltuples` 0. At B: 0
    sequential scans, 12,446 to 20,240 index scans, `reltuples` 16,000 and `relpages` 247.
    The commit rate at B is lower: 249.6 and 258.8/s at 1 writer (A 270.8 and 284.4), 398.0
    and 400.0/s at 4 writers (A 405.2 and 407.8).
  - `lifecycle-churn-100000` at A: 13,997 to 18,745 sequential scans. At B: 2,663 to 2,772
    sequential scans, `reltuples` 1000 and `relpages` 16. The commit rate at B is higher:
    about 280/s at 1 writer and 277/s at 4 writers (A 245 to 262/s).
  - No window had an autovacuum or an autoanalyze of `consumer_queues`.
  - Not shown: why the index plans of the seed of 16 groups cost more. The check did not
    run the explain pass.

**Result: B is slower in `lifecycle-independent`** (at 1 writer, 10.4 %, and at 4 writers,
3.3 %, above the median of A; each B run above the p75 of A; the controls within 0.3 %).
`lifecycle-churn-100000`: equally fit or better (about 12 % below A at 1 and 4 writers).

**Action, by the rule (not done in this check).** Narrow `queueStatisticsRows` to the cells
that stage 4 measured (`publish-single-group`, `publish-fanout` and
`publish-patterns-10000`), and make a new reference.

- The action also removes option A from `lifecycle-churn-100000`, which is about 12 % cheaper
  with it. The rule does not weigh this. The developer can decide otherwise.
- The result at 1 and 4 writers agrees with the lead of RFC 0065 at 4 to 16 writers, but
  does not measure 8 and 16 writers.

**Runtime and use.** 4 reports, 118 to 120 s each. Database `memory_peak` 68 to 441 MiB,
`database_bytes` 15 to 67 MiB, the database used 23 % to 87 % of its 2 logical CPUs.

### OL3: revision of 2026-12-23, item 9 open again

The coordinator decided this revision on 2026-12-23, after a review of the records of stages
4 and 5 and of the capacity reference of item 17 (RFC 0061), and before any run of it.
Issue #27, item 9. No rule of this section changes after a run.

**Finding of the review.** Autovacuum processes a seed template of option A after its build.
An analyze sets `reltuples` of `consumer_queues` to 0. A vacuum removes the 16 empty pages
(server log: "pages: 16 removed, 0 remain") and sets the sizes to 0. Each copy that is made
after that starts with the statistics of an empty queue, as before option A.

- **Cause.** The seed session removes the 1000 rows of each group. The counters of the table
  keep these changes (`n_mod_since_analyze` 2000, and `n_dead_tup` or `n_ins_since_vacuum`
  1000). From the counters, autovacuum analyzes or vacuums the template, also with
  `ALLOW_CONNECTIONS FALSE`.
- **Local try of the review** (QA image, PostgreSQL 18.6, `autovacuum_naptime` 1 min): one
  template lost its pages and sizes 42 to 62 s after its build (two tries), and one template
  lost its `reltuples` by an analyze. A template with its counters set to 0 at the end of the
  seed session kept 16 pages and 1000 for 3.6 minutes, the full try.
- **Facts in the reports with the seed version `b2b72539`.** The values are `reltuples` and
  `relpages` of `consumer_queues` before the window, in each load sample of a reseeded cell.
  The recover cells have no such values, so the counts do not include them.

| Reports                                                                 | Reseeded load samples | With lost statistics (0 / 0)                                                |
| ----------------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------- |
| Stage 4: `ol3-smoke-seed`, the 8 runs of the pair, `ol3-ab-b-1` to `-5` | 3 + 72 + 45           | 0                                                                           |
| Stage 4: `ol3-abq-b-1`                                                  | 6                     | 0                                                                           |
| Stage 4: `ol3-abq-b-2`                                                  | 6                     | 2: `publish-single-group`, 1 and 4 writers, repetition 1 (2207 and 3559 µs) |
| Stage 5: `ol3-reference-2026-12-23`, `ol3-quick-1` to `-3`              | 27 + 18               | 0                                                                           |
| `ol3-chk-b-1`, `ol3-chk-b-2` (the check of option A)                    | 8 + 8                 | 0                                                                           |
| RFC 0065: `cap21-p1-c5`                                                 | 5                     | 0                                                                           |
| RFC 0065: `cap21-p3-c5`, `cap21-p2-c5`, `cap21-m1`                      | none                  | Not known: an open-loop hold does not record these values                   |
| RFC 0061: `main-pilot-2026-12-23` (P)                                   | 90                    | 73, in the 10 reseeded load workloads                                       |
| RFC 0061: `main-2026-12-23` (R)                                         | 90                    | 90                                                                          |

- **Why the short runs lost few samples.** At its start, the harness removes the templates of
  each other seed version in its volume (`qa/capacity.js`, "Templates of an older seed are
  never used again"). The order A, B, B, A thus built new seeds at the first run of each side
  after a change: `ol3-abq-b-1` built them at 12:21 UTC, and `ol3-abq-b-2` used them from
  12:22:57 UTC. In its two lost samples, `consumer_queues` had 12,394 and 23,836 sequential
  scans. Stage 5 built new seeds at 12:28 UTC and lost none. P built its seeds and ran for
  62 minutes, and R used them 1 to 2 hours after their build.

**Corrections of the records.** Each corrected section has a note that points to this list.

1. **Stage 4.** In `ol3-abq-b-2`, the two samples of `publish-single-group` started with
   lost statistics. "From the first event of each window" is not true for them. The ratio
   0.772 of B / A at 4 writers includes the sample of 3559 µs. The samples at 1 writer and the
   pair had no lost statistics.
2. **Stage 4, the spread of B.** 1.0 % in `publish-single-group` and 1.3 % in
   `publish-patterns-10000`, not 1.1 % and 1.4 % ((largest − smallest) / median). 0.8 % in
   `publish-fanout` is correct.
3. **Stage 5.** The runs were from 12:28 to 12:37 UTC, not "13:28 to 13:37 local time". "The
   three cells have one mode" is true only for these runs, with seeds that were 0 to 9
   minutes old. `Done when` was not true: with older templates, the seeds lose the
   statistics, and the quick runs can flag the cells again. Item 9 is open again
   (`docs/backlog/2-important/9-bimodal-cells.md`).
4. **The check of option A.** "The seed names have the seed version, so A and B use their own
   seeds in that volume" is not correct: each start removed the templates of the other side,
   so `ol3-chk-a-2` and `ol3-chk-b-1` built their seeds again. The checked samples had no
   lost statistics (0 of 8 in each B run), so the result of the check does not change.
5. **"OL3: revision of 2026-12-23, before the smoke of option A".** The test read the profiles
   with no opt-in workloads, so it asserted 14 workloads. `queueStatisticsRows` also gave rows
   to `lifecycle-independent` and `publish-paced`: option A reseeded 16 workloads. The comment
   in `seedTemplate` said that with 0 pages the planner estimates 0 rows: it estimates 1 row,
   as the table of that section shows.

**The change** (branch `ol3-narrow-statistics`, from `d129674`).

- **The narrowing.** This is the action of the rule of "OL3: check of option A on other
  reseeded workloads": B is slower in `lifecycle-independent`. `queueStatisticsRows` gives
  1000 rows for each group only to `publish-single-group`, `publish-fanout` and
  `publish-patterns-10000`, the cells that stage 4 measured. Each other workload gets 0.
- **The cost of the narrowing.** `lifecycle-churn-100000` loses option A, which made it about
  12 % cheaper at 1 and 4 writers. The rule does not weigh this. It is a candidate for item
  36 (`queue-plans-after-empty-analyze`): a fix in the product can give that cell the plans
  of a queue with work.
- **The 16 workloads of option A before the narrowing:** `lifecycle-churn-100000`,
  `lifecycle-independent`, `publish-churn-1000`, `publish-churn-100000`,
  `publish-distinct-groups`, `publish-fanout`, `publish-large-body`, `publish-paced`,
  `publish-patterns-100`, `publish-patterns-1000`, `publish-patterns-10000`,
  `publish-single-group`, `recover-crash-socket`, `recover-crash-terminate`,
  `recover-quiet-group-socket` and `recover-quiet-group-terminate`. After the narrowing: 3.
- **The seed name.** A seed with option A has the suffix `_stats`. Reason:
  `publish-large-body`, `recover-crash-terminate` and `recover-crash-socket` have the same
  other values as `publish-single-group` (`1_2_0_0_0`). Without the suffix, the first
  workload that builds the template decides its content. The suffix is in the text of
  `seedTemplate`, so `seedVersion` changes from `b2b72539` to `8443691e`, and each seed is
  built again. A narrowing in `qa/capacity-core.js` alone does not change `seedVersion`: the
  volumes have templates of `b2b72539` with option A in 14 workloads, and a run would use
  them.
- **The fix of the decay.** At the end of the seed session of a seed with option A,
  `seedTemplate` runs `pg_stat_force_next_flush()`, then
  `pg_stat_reset_single_table_counters('consumer_queues'::REGCLASS)`. The counters of the
  removal are sent first, so the reset includes them. Autovacuum then sees no change to
  process.
- **The use-time check.** A measurement of a cell with option A gets the flag
  `seed_statistics_lost` when its copy has `reltuples` of `consumer_queues` at 0 or below, or
  0 pages. `measure` reads the values before the window, `measureOpen` and `measureRecovery`
  read them after the copy. The rule (`flagRules`): the rate, the CPU for each event, the p95
  and the p99 are not valid. An open-loop hold with the flag is also `not valid`. Open-loop
  holds and recoveries record the values in `seed_statistics`.
- **The test** (`node --test qa/capacity-core.test.js`, SOP 0021, step 2) asserts the full
  list of the workloads with rows, in each profile with its opt-in workloads: exactly the three
  cells. It asserts 0 for the 13 other workloads and for H, P and `publish-unassigned`. It
  asserts the flag for each lost state (`reltuples` 0 with 16 pages, 0 pages, both, `-1`, no
  value) in the three cells, no flag with 1000 and 16, and no flag in a cell with no option A.
  The flag has its rule in the test of the flags.

**Limits of the change.**

- After the narrowing, only `measure` can set the flag: no open-loop or recover workload has
  option A. The rule does not include `recovery_ms`.
- `make check` does not run the capacity harness. The smoke on sds-01 is the first run of the
  new seed code with the role of the harness.
- The seeded rows are written as a publish window writes them: assigned to the live consumers
  in turn and confirmed, not finalized. Other windows write other rows. A lifecycle window
  finalizes each event. A churn group has many offline consumers (100,000 in
  `lifecycle-churn-100000`). A recover window holds unconfirmed work and recovers it. The
  pacer job assigns the work of a paced group. Thus the seeded statistics fit the publish
  cells only. This agrees with the narrowing, but the reason of the narrowing is the rule.

**Proof on the workstation.** It is a property of the server, so a `node --test` of a pure
function (SOP 0021, step 2) cannot show it. On 2026-12-23 from 20:22 to 20:34 UTC, a temporary container
`ol3-narrow-proof` of the QA image `eventlog-qa-postgres:local` (PostgreSQL 18.6, autovacuum
on, `autovacuum_naptime` 1 min, `log_autovacuum_min_duration` 0) built two templates with
the statements of the seed session of option A (one group, two live consumers, 1000 rows):
"none" as on `main`, and "fix" with the two statements at the end. Then, each 30 to 33 s
for 701 s, it made a copy of each template (`CREATE DATABASE … TEMPLATE … STRATEGY
FILE_COPY`), read `relpages`, `reltuples`, the real pages and the rows of `pg_stats` of
`consumer_queues` in the copy, and removed the copy. The script is
`/tmp/claude-1000/-home-erik-Development-eventlog/0d26e0c1-5fed-4754-aafa-526c4c9b7ed5/scratchpad/item9/proof.sh`,
its output `proof.out` beside it. The container is removed.

| Copy made after the build | "none": `relpages` / `reltuples` / pages / `pg_stats` rows | "fix"               |
| ------------------------- | ---------------------------------------------------------- | ------------------- |
| 0 s and 33 s              | 16 / 1000 / 16 / 13                                        | 16 / 1000 / 16 / 13 |
| 66 s to 701 s (21 copies) | 0 / 0 / 0 / 13                                             | 16 / 1000 / 16 / 13 |

- The server log had an automatic analyze of `seed_none.public.consumer_queues` at
  20:23:28 UTC, and none of `seed_fix`. The filter of the script did not capture a vacuum
  line, but the copies of "none" from 66 s on had 0 real pages, so a vacuum truncated the
  table.
- "fix" kept 16 pages and 1000 for 701 s, and the copy made at 701 s kept them. The column
  statistics stayed in both templates.
- The counterexample: "none" fails the use-time check from 66 s on, and "fix" passes it.
- The try uses `psql` as the superuser of the container. The seed session of the harness uses
  the admin role of its container, which is also a superuser: `pg_restore_relation_stats`
  and `session_replication_role` in the same session need that already.

**Runs.** All alone on sds-01, with no other container with the label `eventlog.qa.run`, from a
clean detached worktree at the commit on `main` with the change (tag `run/ol3-item9`), with its
own `node_modules` and `.agents` linked to the `.agents` of the main tree. `S`, `B` and `C5` are
the variables of "OL3: revision of 2026-12-22, before the first run", and
`A="--cpuset 6,14 --cgroup-parent bench.slice --max-load 12 --timeout 20"`, as in stages 4 and
5. The first run removes the templates of `b2b72539` in the volume `cpu-6_14` and builds the new
seeds (the harness, at each new seed version). The later runs use these seeds, so the seeds get
older through the runs.

| Order | Step                | Command                                                                                                                            | Runs |
| ----- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 1     | Smoke, not measured | `$S ol3-fix-smoke --profile quick --only $C5 --writers 1 --repetitions 1 --explain $A`                                             | 1    |
| 2     | The pair at B (L10) | `$S ol3-fix-none-K $B --probe no-autovacuum $A` and `$S ol3-fix-analyze-K $B --probe no-autovacuum --autoanalyze-offset-ms 500 $A` | 4+4  |
| 3     | Stage 5, reference  | `$S ol3-fix-reference --profile capacity --only $C5 $A`                                                                            | 1    |
| 4     | Stage 5, quick (L8) | `$S ol3-fix-quick-K --profile quick --only $C5 $A`, each with `make bench-compare` against `ol3-fix-reference`                     | 3    |

- The order of the pair: N, A, A, N, N, A, A, N (K from 1 to 4 in each arm).
- **V, a valid run.** The receipt label is `alone`, the report status is `complete`, the
  report has no problem, the label `reserved` at the start and the end, `seed_version` is
  `8443691e`, and no measurement has the flag `seed_statistics_lost`. Also, in each sample
  of the three queue cells, `reltuples` and `relpages` of `consumer_queues` before the window
  are above 0.
- **Lost statistics stop the item.** A run with the flag or with a sample at 0 is not
  replaced: the fix fails. The item stops, and the record gives the samples.
- **A neighbor.** A run with the label "with neighbors" is replaced by the next number of its
  step, with the same options. At most 2 replacements in this revision. At the third, stop.
- **The smoke passes** when it is valid by V, `cache.templates_built` has the 5 templates of
  C5 with the suffix `_stats` only in the names of the three queue cells, and each of the three
  queue cells has index plans by the rule of the smoke of "OL3: revision of 2026-12-23, before
  the smoke of option A" (index scans and `Index Only Scan` of `consumer_queues_last_assigned`
  and `consumer_queues_last_confirmed`, and the sequential scans below 17,988, 25,551 and
  17,954). A smoke that fails stops the item.
- **The pair** passes by L10 of that revision: each queue cell gives "no switch" of L5. No
  repeat.
- **Stage 5** passes by L8 (no change). A quick run that is disturbed (H at 1 writer has a CPU
  flag) is replaced one time.
- **Item 9 is done** when the smoke, the pair and stage 5 pass. Then the capacity reference P
  and R of RFC 0061 run (R2 to R5, the names `main-pilot-2026-12-23b` and `main-2026-12-23b`).
  A sample of P or R with lost statistics stops R, and item 9 opens again.

**Limit of these runs.** The runs of stages 4 and 5 lost the statistics in 2 of 177 samples,
because their seeds were new. Thus the smoke, the pair and stage 5 can pass with no fix. They are
gates of validity. The evidence of the fix is the proof on the workstation, and P and R: with
the old code, they lost the statistics in 73 and 90 of 90 samples.

**Estimate (RFC 0064).** The smoke, 8 runs of the pair, the reference and 3 quick runs: about
35 minutes serial (stage 4 and 5: 34 to 88 s for each run, the reference 274 s), and the new
seeds of C5 (under 10 s in stage 4). P and R: about 62 and 43 minutes (RFC 0061), in a cycle
of their own. `make format`, `make lint` and `make check`: about 16 minutes. AI work: 300k to
500k tokens for each cycle.

### OL3: result of the runs of item 9 (2026-12-23)

All runs: sds-01, alone, from the clean detached worktree at `6a54207` on `main` (tag
`run/ol3-item9`, the change of "OL3: revision of 2026-12-23, item 9 open again", cherry-picked
as `94d0dcc` and `6a54207`), with its own `node_modules` and `.agents` linked. Database on
`6,14` in `bench.slice` with no quota and 1 GiB, `--max-load 12`, the commands and the order of
the revision. 13 runs from 20:59 to 21:27 UTC, serial. CPU values are the database CPU for each
event, in µs.

- **Validity (V).** Each run has the receipt label `alone`, the status `complete`, the label
  `reserved` at the start and the end, no problem, and the seed version `8443691e`. No
  measurement has the flag `seed_statistics_lost`. In each of the 120 samples of the three
  queue cells, `reltuples` and `relpages` of `consumer_queues` before the window are above 0.
  No run is replaced.
- **A start with no run.** The first start of the smoke had the options of `A` as one argument
  (zsh does not split a variable), and the controller refused it before the transfer. Nothing
  ran on the host. The runs then used a bash script.

**Smoke (`ol3-fix-smoke`, receipt `d8541c7f`): passed.** It removed the templates of
`b2b72539` in the volume `cpu-6_14` and built the 5 templates of C5 in 0.0 to 3.9 s:
`seed_8443691e_0_0_0_0_0`, `_1_2_0_0_0_stats`, `_4_2_0_0_0_stats`,
`_1_2_0_0_0_p10000_stats` and `_1_2_1000_100_0`. The suffix `_stats` is only in the three
queue cells.

| Cell                     | `reltuples` / `relpages` before | Sequential scans (limit) | Index scans of `last_assigned` / `last_confirmed` | Consumer choice in the explain pass                    |
| ------------------------ | ------------------------------- | ------------------------ | ------------------------------------------------- | ------------------------------------------------------ |
| `publish-single-group`   | 1000 / 16                       | 0 (17,988)               | 4238 / 4238                                       | `Index Only Scan Backward using …_last_assigned` (96)  |
| `publish-fanout`         | 4000 / 62                       | 0 (25,551)               | 7776 / 7776                                       | `Index Only Scan Backward using …_last_assigned` (202) |
| `publish-patterns-10000` | 1000 / 16                       | 0 (17,954)               | 4270 / 4270                                       | `Index Only Scan Backward using …_last_assigned` (107) |

The confirmation check used `Index Scan using consumer_queues_last_confirmed`. No window had
an autovacuum or an autoanalyze of `consumer_queues`.

**The pair at B (L10): no switch in each cell.** `ol3-fix-none-1` to `-4` and
`ol3-fix-analyze-1` to `-4` (receipts `686c75cc`, `3ee782d8`, `009171f1`, `ca82a688`,
`22415c54`, `da6c9015`, `36b9f2ec`, `99e9c890`), order N, A, A, N, N, A, A, N. Each run built
no template.

| Cell                         | Median N | Median A | Ratio | Fast / slow, N | Fast / slow, A | L5        |
| ---------------------------- | -------- | -------- | ----- | -------------- | -------------- | --------- |
| H `publish-no-subscriptions` | 271.7    | 270.9    | 1.003 | 12 / 0         | 12 / 0         | No switch |
| `publish-single-group`       | 1961.3   | 1973.9   | 1.006 | 12 / 0         | 12 / 0         | No switch |
| `publish-fanout`             | 6077.9   | 6100.7   | 1.004 | 12 / 0         | 12 / 0         | No switch |
| `publish-patterns-10000`     | 1959.9   | 1974.6   | 1.007 | 12 / 0         | 12 / 0         | No switch |
| P `publish-history-1000`     | 1964.8   | 1977.4   | 1.006 | 12 / 0         | 12 / 0         | No switch |

F is the third lowest sample of arm N (L2). The medians agree with the pair of stage 4 within
0.7 %.

**Stage 5 (L8): passed.** The reference `ol3-fix-reference` (receipt `dc181fdd`) and
`ol3-fix-quick-1` to `-3` (receipts `c97f9b71`, `f0987332`, `cad6b30f`). Each `make
bench-compare` against the reference: "10 cells compared at a 25 % margin, 0 flagged, 0 with a
rate or a cpu/event that is not valid". No quick run was disturbed.

| Cell                         | Reference, 1 writer | Quick, 1 writer  | Reference, 4 writers | Quick, 4 writers |
| ---------------------------- | ------------------- | ---------------- | -------------------- | ---------------- |
| H `publish-no-subscriptions` | 272, 268, 269       | 271, 272, 272    | 389, 389, 387        | 391, 388, 392    |
| `publish-single-group`       | 1961, 1968, 1959    | 1967, 1962, 1956 | 2755, 2727, 2726     | 2744, 2731, 2736 |
| `publish-fanout`             | 6103, 6096, 6169    | 6071, 6072, 6073 | 7272, 7371, 7230     | 7273, 7301, 7305 |
| `publish-patterns-10000`     | 1953, 1979, 1961    | 1962, 1966, 1963 | 2742, 2732, 2769     | 2750, 2729, 2748 |
| P `publish-history-1000`     | 1986, 1989, 1985    | 1988, 1988, 1986 | 2719, 2726, 2704     | 2750, 2728, 2738 |

Each quick sample is at most 1.2 % above the median of the reference in its cell. In 5 windows
of the reference (`publish-fanout` and `publish-patterns-10000`), autovacuum analyzed and
vacuumed `consumer_queues` while it had the rows of the window. Their costs are in the range of
the other samples.

**Done.** OL3 records what switched between the two modes: the seeds froze the statistics of
an empty `consumer_queues`, so the queue statements read the whole queue with sequential scans
until autovacuum analyzed the queue. Option A gives the seeds of the three cells the pages and
the statistics of a queue with work. The fix of item 9 keeps them in the template, and the
flag `seed_statistics_lost` shows each copy that does not have them. The smoke, the pair and
stage 5 pass, with no lost statistics. `Done when` of item 9 is true, so the item is removed.

- **Limit.** The seeds were 0 to 27 minutes old in these runs, and the runs of stages 4 and 5
  lost the statistics in only 2 of 177 samples with the old code. Thus these runs do not show
  the fix over a long time. The proof on the workstation (701 s) and the capacity reference P
  and R of RFC 0061 do: a sample of P or R with lost statistics stops R and opens the item
  again (the revision).
- **Next.** P `main-pilot-2026-12-23b` and R `main-2026-12-23b` (RFC 0061, R2 to R5).

**Runtime and use.** 13 reports, 34 to 268 s each: the smoke 34 s, each run of the pair 83 s,
the reference 268 s, each quick run 64 s. Database `memory_peak` 68 to 270 MiB,
`database_bytes` 15 to 40 MiB, the database used 23 % to 76 % of its 2 logical CPUs. AI work:
not counted.

### OL1: cause and fix (2026-11-29)

**Cause.** The A1 waiting query (group as a range, order by group and event) chooses
`consumer_queues_unassigned (event_id)` and a top-N Sort, not the waiting index, when the
statistics show almost no unassigned work. The capacity seeds are analyzed with no waiting
row, as a queue that was drained. The plan then reads all unassigned work of every group,
and sorts it, for each choice. At 1 writer nothing waits, so it costs nothing. At 4 writers,
2 consumers fall behind, so work waits, and each confirmation reads the whole backlog. The
history size does not matter. The due batch is not the cause: it runs only in the step.

Evidence: a temporary `bench-micro` probe (`micro/ol1-plans-1.json`, `-2.json`), a group with
1,000 finalized rows and 2 consumers, analyzed with no waiting row, then 200 waiting rows,
300 publications and confirmations for each design, alternated. Plans with the values and
generic, as PL/pgSQL runs them:

| Design                                     | Plan                                                            | Waiting query, 200 waiting | No waiting work |
| ------------------------------------------ | --------------------------------------------------------------- | -------------------------- | --------------- |
| Equality (`aa25120`)                       | `consumer_queues_unassigned`, no Sort                           | 1.9–2.3 µs a call          | 1.4 µs          |
| Range (A1)                                 | `consumer_queues_unassigned`, top-N Sort over every waiting row | 25.4–25.6 µs a call        | 1.6–1.7 µs      |
| Range in a function with sorting off (fix) | `consumer_queues_waiting`, no Sort, 0 removed                   | 6.3–7.1 µs a call          | 3.6–3.7 µs      |

The range read grows with the backlog. The fix does not. Its call costs about 2–5 µs more
than the inline equality, for the function call and its setting. With the statistics of the
pgTAP seed of A1, all three read the waiting index, so the A1 plan check did not see it.

**Fix.** Both waiting queries move into `consumer_queues_next_waiting` (lineage 0150), with
`SET enable_sort = OFF` and `SET enable_incremental_sort = OFF`, as the lists do (RFC 0033).
Without a Sort, only an index that starts with the group gives the order, and the smallest is
the waiting index. The setting is on the small function, so it does not apply to the appends,
projections and due query of the assignment, which A1 rejected. `assignment-plans.sql` plans
the function's statement with its settings. The deadline is compared with the clock of the
call, not of each row.

**Limits, set before the A/B.** A is `main` (`f33d915`, the same lineage as `97755b5`), B is
the fix. `make bench PROFILE=quick ONLY=publish-history-1000,publish-history-1000000`, A, B,
A, B, alone on the host. For each of the two cells:

| Check                          | Pass when                                                                                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The cost is gone, at 4 writers | Both runs of B cost less CPU for each event than both runs of A, and the median of B is at least 10 % below the median of A (the spread between runs, SOP 0006). Expected: about −15 to −18 %, to the level of `aa25120`. |
| No new cost, at 1 writer       | Not both runs of B more than 10 % above the median of A.                                                                                                                                                                  |

A result between the two is no decision, not a pass.

**Result (2026-11-29).** Reports `capacity/ol1-fix-ab-{main,fix}-{1,2}.json`. Run order: A, B, A, B.
Host load 2.2–2.5. No errors. The database was at its CPU quota in every window.

| Cell                                 | A, `main`     | B, the fix    | B median against A median | Verdict                                                                     |
| ------------------------------------ | ------------- | ------------- | ------------------------- | --------------------------------------------------------------------------- |
| `publish-history-1000`, 4 writers    | 1408, 1544 µs | 1210, 1177 µs | −19 %                     | Pass                                                                        |
| `publish-history-1000000`, 4 writers | 1494, 1456 µs | 1455, 1280 µs | −7 %                      | No decision: both runs of B are below both runs of A, but by less than 10 % |
| `publish-history-1000`, 1 writer     | 806, 850 µs   | 841, 809 µs   | −1 %                      | Pass                                                                        |
| `publish-history-1000000`, 1 writer  | 833, 898 µs   | 880, 785 µs   | −3 %                      | Pass                                                                        |

Isolated, from the statements of each measurement at 4 writers: the assignment after a
confirmation took 773 and 1113 µs a call on `main`. With the fix it took 347–407 µs and
478–508 µs. So the waiting read no longer grows with the backlog in either cell. The
first B run of the 1,000,000 cell lost that gain elsewhere in the write. One more A/B pair of
that cell decides it.

`assignment-plans.sql` has a drained-statistics case: the seed is analyzed with no waiting
row, and then work waits in the busy group. With the SET clause removed as a test, it fails
(`consumer_queues_unassigned, 1 sorts`), and the 8 earlier checks still pass. So the earlier
seed could not detect this regression.

**Note (audit of the RFCs, 2026-12-16):** OL1 is retired. The A/B pair that decides
`publish-history-1000000` did not run. The commits of OL1 (`97755b5`, `aa25120`, `dfacad5`,
`599e0db`) are not in this repository. The next capacity reference of main on sds-01
replaces this comparison.
