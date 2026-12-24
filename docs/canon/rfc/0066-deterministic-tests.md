# RFC 0066: Deterministic tests

2026-12-17 to 2026-12-22 · Developer and Claude Code · Outcome: Accepted; SOP 0021, the pacer
back-off probe counts each try, pgTAP counts the retries of the consumer entry points, a probe
covers a failing schedule, and each try has a start time (issue #23)

## Job

[Issue #21](https://github.com/superhero/eventlog/issues/21) asks for a fix of the flaky
pacer back-off test, and a review of the tests that calculate an outcome from time. The aim is
assertions that find real defects and do not fail because of the load of the machine. The
findings of the issue are seed research, not a decision.

## Evidence

The back-off test sampled `pg_stat_activity` each 5 ms, and counted the waits on the group
lock. The lock timeout is 20 ms. The check logs of 2026-12-11 to 2026-12-15 have 36 passed
runs and 7 failed runs. Each failed run has the planned list of pauses with exactly one wait
missing:

| Run              | Gaps that the sampler saw (s)              | Missing wait |
| ---------------- | ------------------------------------------ | ------------ |
| 2026-12-11 13:35 | 0.24, 1.26, 1.65, 3.31, 6.45, 10.12, 10.04 | 3            |
| 2026-12-12 06:00 | 0.23, 0.43, 0.84, 1.64, 3.28, 16.58, 10.11 | 7            |
| 2026-12-12 17:42 | 0.43, 0.87, 1.64, 3.30, 6.51, 10.08, 10.11 | 1            |
| 2026-12-13 11:37 | 0.43, 0.87, 1.65, 3.29, 6.49, 10.03, 10.08 | 1            |
| 2026-12-15 03:20 | 0.22, 0.46, 0.83, 1.68, 3.32, 16.60, 10.07 | 7            |
| 2026-12-15 22:09 | 0.24, 1.26, 1.65, 3.29, 6.49, 10.09, 10.10 | 3            |
| 2026-12-15 23:57 | 0.43, 0.83, 1.65, 3.31, 6.50, 10.10, 10.12 | 1            |

- In each run the pacer made all 9 tries, and the last came about 33.1 s after the first.
- No gap passed its pause by more than about 0.12 s.
- So the sampler failed, not the pacer. The count (9 in 36 s) and the bound of the pause plus
  0.5 s never failed.

## Findings and decisions

1. **Pacer back-off: fixed.** A test-only hook cannot count a try: with the held group lock,
   the step fails in `consumer_group_lock`, before it writes anything, so a sequence or a QA
   trigger is never reached. Another injection removes the real lock timeout (SQLSTATE
   55P03). So the pacer sends one `RAISE DEBUG` message for each failed try of a group or a
   schedule, with its number, its time and the earliest time of the next try. The failure and
   the next time come from one clock read. Since issue #23 the message also gives the start,
   from the clock read directly before the call. At the defaults no log and no client gets
   it. The new probe `qa/pacer-back-off.js` sets `client_min_messages = debug1` in its own
   session, and counts each try from these messages. The bounds stay, now on the server
   clock.
2. **The policy is a pure function.** `consumer_queues_pace_pause (failures)` gives the pause:
   0.2 s, doubled after each failure, at most 10 s. pgTAP `pacer.sql` proves the values for 1
   to 9 failures, and that the pacer calls it for schedules and for groups. The behavior does
   not change.
3. **The count of 9 tries stays.** The issue says that a back-off gives the earliest time of a
   retry, not an exact schedule. That is true, but in 36 s the margin is wide: try 9 needs
   about 33 s, and try 10 cannot come before 42.6 s. The rule set before the load runs: keep
   the count and the bound of 0.5 s if no run uses more than half of a margin (largest delay
   after a pause at most 0.25 s, try 9 at most 34.2 s after try 1). The calculation: the 8
   pauses before try 9 are 32.6 s together, and the run lasts 36 s, so half of that margin of
   3.4 s gives 34.3 s. The rule uses the lower value 34.2 s, set before the runs. The result is
   in "Verification".
4. **Retries: weak, not flaky.** `qa/write-api.js` and `qa/transactions.js` assert that a call
   with a lock timeout of 100 ms lasts 300 ms or more. This assertion cannot fail from load,
   but two attempts on a slow machine pass, and four attempts pass too. Also,
   `qa/write-api.js` commits the lock from a timer of 150 ms, and the append raises 55P03 at
   about 350 ms (100 + 20 + 100 + 30 + 100). So a commit that is 200 ms late fails the probe
   falsely. No run failed for this cause. Fixed now: pgTAP
   `write-retry.sql` counts three attempts of SQLSTATE 55P03 for a single append and for a due
   batch, with the existing sequence. The three scenarios that the probes prove only in part
   have the tag `@partial`. Since 2026-12-22 pgTAP also counts the consumer entry points, and
   an append that succeeds on attempt 3, and the probes have no timer ("Retry counts and the
   failing schedule").
5. **Connection watcher: no change.** 41 recorded runs of `qa/connections-closed.js` found the
   closure in at most 1091 ms (limit 3000 ms), with a run length of 4003 to 4076 ms (limit
   5500 ms). No run failed. The run length and "within about one interval" are outcomes of
   time, so a timing assertion is correct there (SOP 0021, step 7). The fixed start delay of
   500 ms cannot fail falsely: a late start of the run only finds the closure sooner. The
   timed cancel of 1500 ms must come in the sleep of the second interval. It fails falsely only
   if the first scan takes more than 500 ms, and no recorded run came near that.
6. **Notifications: no change.** `qa/queue-notifications.js` already ends with a committed
   sentinel and a comparison of the full list, and makes a round trip on the listener before
   each window. `qa/consumer-unregister.js` uses a later notification as the barrier. The
   window of 200 ms in `tests/sdk/consumer.steps.ts` can only pass falsely, and the probe
   proves the same outcome. The windows before a commit guard what PostgreSQL documents: no
   delivery before the commit.
7. **Methodology: SOP 0021.** No SOP covered the test code. SOP 0021 gives the layer, the
   separation of the policy from the time, direct observation, synchronization on a state, a
   barrier for silence, and the proof of a timing probe 10 times under load.

## The message of the pacer

A message in production code only for a test needs a reason. The message is DEBUG, so the
server log gets it only at `log_min_messages = debug1`, and a client only when its session
asks for it. It costs three `to_char` calls for each failed try, not for each round. It also
helps an operator: a session that runs the pacer by hand sees each try and its next time.

## Verification

`make check-integration ONLY=pacer-back-off` passed 10 times in a row on the workstation
(4 CPUs) on 2026-12-17. `yes` processes under `timeout` raised the load, and each run started
at a 1-minute load of 12 or more. Each run took 131 to 139 s.

| Run | Load at the start (1, 5, 15 min) | Generators | Largest delay after a pause (s) | Try 9 after try 1 (s) |
| --- | -------------------------------- | ---------- | ------------------------------- | --------------------- |
| 1   | 12.30, 9.63, 8.12                | 4          | 0.071                           | 32.896                |
| 2   | 12.15, 10.75, 8.76               | 4          | 0.097                           | 33.112                |
| 3   | 12.48, 10.98, 9.14               | 5          | 0.100                           | 33.113                |
| 4   | 16.02, 13.19, 10.22              | 5          | 0.088                           | 33.055                |
| 5   | 16.34, 14.10, 10.94              | 5          | 0.103                           | 33.095                |
| 6   | 15.70, 14.12, 11.53              | 7          | 0.120                           | 33.106                |
| 7   | 14.64, 15.00, 12.26              | 7          | 0.100                           | 33.019                |
| 8   | 15.79, 15.99, 13.06              | 7          | 0.115                           | 33.120                |
| 9   | 13.63, 14.94, 13.05              | 7          | 0.119                           | 33.133                |
| 10  | 15.90, 15.71, 13.63              | 7          | 0.100                           | 33.043                |

Each run counted 9 tries. The largest delay was 0.120 s (limit of the rule 0.25 s), and try 9
came at most 33.133 s after try 1 (limit of the rule 34.2 s). So by the rule of decision 3,
the count of 9 tries and the bound of 0.5 s stay. `make check` passed before each code
commit: one check for 897063b, and one check for 284c7c7 and 8a63d40 together. After the
review, the probe sorts the messages by their level, and pgTAP proves that the old expression
is gone from the pacer; `make check` passed again.

## Retry counts and the failing schedule

Done on 2026-12-22 for the backlog item `consumer-retry-attempt-count` (issue #27).

- **Consumer entry points.** Five have a retry, not the three of the earlier feature:
  register, confirm, unregister, the handling of a dead letter, and the unregistration of
  another consumer. A fixture trigger raises 55P03 on the coordination events of one group.
  pgTAP `write-retry.sql` counts three attempts for each, with the sequence of the fixture.
  The consumer registers before the fixture exists, so the connection is online for the
  unregistration of another consumer. That case passes the caller as the other consumer, so
  it does not go through the branch of `consumers_unregister` for another actor. The retry
  loop is the same, so the count is valid.
- **An append that succeeds on attempt 3.** The fixture fails only the first attempts when
  the body has `failures`. With 2 failures, the append stores one event on attempt 3 and
  returns its ID. A policy of 2 attempts raises 55P03, and a policy of 4 attempts fails the
  counts.
- **No timer in the probes.** `qa/write-api.js` and `qa/transactions.js` do not read an
  elapsed time as a count (SOP 0021, step 6). The release case of `qa/write-api.js` commits
  when `pg_locks` shows that the writer waits. It uses the lock timeout of the connection
  (5000 ms): with 100 ms, the commit must come within about 350 ms, also when the probe waits
  for a state. Thus this case proves a release in the first wait, and pgTAP owns the claim
  "a later attempt". The idempotent append of the same probe also waits for that state, not
  for 200 ms.
- **Snapshot of the activity view.** A session in an open transaction reads
  `pg_stat_activity` once, and sees that copy until the transaction ends. `pg_locks` is live.
  The observer of the release case holds the lock in an open transaction, so it polls
  `pg_locks` (SOP 0021, step 4).
- **Failing schedule.** The probe `qa/pacer-failing-schedule.js` holds the schedule lock of a
  due schedule, and runs the pacer with a lock timeout of 20 ms. It counts each try from the
  DEBUG messages, and cancels the run at try 7. It asserts the numbers of tries 1 to 7, the
  pauses 0.2, 0.4, 0.8, 1.6, 3.2, 6.4 and 10 s, that no try comes before its pause ends, one
  warning with SQLSTATE 55P03, and no "schedule run". It is a new probe, so the timing probe
  of the groups, proved under load, does not change. It has no upper bound and no count in a
  time, so step 9 of SOP 0021 does not apply.
- **First run:** `[try, seconds after try 1, pause]`: `[1, 0, 0.2]`, `[2, 0.228, 0.4]`,
  `[3, 0.658, 0.8]`, `[4, 1.490, 1.6]`, `[5, 3.132, 3.2]`, `[6, 6.396, 6.4]`,
  `[7, 12.849, 10]`. `make check-integration ONLY=write-api,transactions,pacer-failing-schedule`
  passed in 131 s, with 34 of 34 pgTAP tests of `write-retry.sql`.
  `make check` passed in 692 s.

## Dispatch time of a try (issue #23)

[Issue #23](https://github.com/superhero/eventlog/issues/23) asks if the probe can find a retry
that starts too early. The probe compared the next failure with the end of the pause. The wait
for the lock comes before the failure, so it can hide an early start. For example: a try is
permitted at 200 ms, starts at 190 ms, and fails at 210 ms after a lock wait of 20 ms. The
probe saw a delay of 10 ms and passed. This example shows a gap in the assertion. It does not
show that the pacer starts a try early.

Decisions (2026-12-22, set before the runs):

- **The message gives the start of each try**, for a group and for a schedule. The pacer
  reads the clock directly before it calls the step or the run, and gives that time to the
  call. The signature of `consumer_queues_step` does not change: it already takes the clock.
  The message of a group is now:
  `the pacer step of group % started at % and failed at %, try %: the next try is not before %`.
  pgTAP `pacer.sql` proves the call form and both messages.
- **Lower bound on the start:** from try 2, `started[n] >= until[n-1]`, in both probes.
- **Upper bound stays on the failure:** each try fails less than 0.5 s after the end of the
  pause before it. No assertion gets weaker. The failure delay is the start delay plus the
  lock wait. The lock wait lasts until the lock timeout of 20 ms, and longer under load, so the
  bound also limits the start.
  The failure delays of 2026-12-17 use the same bound. The other option, the upper bound on
  the start, makes the check about 20 ms weaker.
- **Rule for the runs:** the 9 tries and 0.5 s stay if no run has a failure delay above 0.25 s,
  and try 9 fails at most 34.2 s after try 1 (decision 3). The start delay is recorded, with
  no limit of its own. One start delay below 0 is a suspected defect of the pacer: stop, and
  get the evidence.

**The parser and the checks are a pure module**, `qa/pacer-tries.js`, so synthetic messages go
through the same code as the live probe (SOP 0021, step 7). `qa/pacer-tries.test.js` runs in
`make lint`. T0 is the failure of try 1; try 2 may start at 200,000 µs and fails at
220,000 µs:

| Case | Input                                        | Result                      |
| ---- | -------------------------------------------- | --------------------------- |
| a    | start of try 2 at 199,999 µs                 | fails, names try 2          |
| b    | start at 200,000 µs                          | passes, start delay 0       |
| c    | start at 200,001 µs                          | passes, start delay 1 µs    |
| d    | no start time (the old message)              | fails: no valid start time  |
| e    | a start with milliseconds only, or a word    | fails: no valid start time  |
| f    | a valid start, and a pause of 0.5 s, not 0.4 | fails on pause 2            |
| g    | upper bound 0.5 s: failure 499,999 µs late   | passes; 500,000 µs fails    |
| h    | no upper bound, failure 5 s late             | passes (the schedule probe) |
| i    | tries 1 and 3 only                           | fails on the numbers        |
| j    | a start after the failure                    | fails                       |
| k    | a message of another item                    | not a try                   |
| l    | a start equal to the failure                 | passes, both delays 20 ms   |

Case a holds the failure time fixed, so it finds a reuse of the failure field. Case e finds
a loss of the microseconds. pgTAP `pacer.sql` also checks the order of the arguments of
both messages: `started_at`, then `failed_at`, then `retry_at`. A message that gives
`failed_at` as the start has the same format string, so a check of the format only does not
find it.

**Warning in the server log.** The scenarios name the server log, and the probes checked only
the warning that the client got. Now each probe also reads the log of the container up to a
barrier line, a warning that another session raises after the run. A read of the log stops
at the barrier, and is done again until the barrier comes. The log must have the warning one
time before the barrier. Six old check logs of 2026-12-11 to 2026-12-15 had exactly one such
line each, for example `WARNING:  the pacer step of group qa-pacer-backoff failed: canceling
statement due to lock timeout (SQLSTATE 55P03)`.

**Runs (2026-12-22).** `make check` passed before commit 422f567, at a 1-minute load of 7.50.
The runs used commit 58cc808 for the pacer: `lineage/0142`, `tests/pgtap/pacer.sql`,
`qa/pacer-*.js` and `qa/server-log.js`. During the runs, HEAD moved from c3740f9 to 86844aa,
with changes of other agents to the benchmarks, the bench target of `Makefile` (`635002e`) and
the documents only. The tree also had changes
of other agents that were not committed, in `Makefile` and in other files of `qa/`, not in these
files. The rule of the runs was to wait up to 20 minutes for 2 quiet minutes, and then to run.
That rule was in the script of the runs, not in an SOP. The host was not quiet: at 20:12 the
load was 8.72, and another agent ran `make check` and `qa/run.js integration`. So the runs
started, and the other checks are a fact of each run. The coordinator (Claude Code) accepted the
runs after they ended. The reason is the direction of the developer of 2026-12-22: runs share
the host and do not wait for each other. The developer did not review this decision. SOP 0021,
step 9 now says that other runs can use the host. Thus these runs are less comparable with the
runs of 2026-12-17, which had no other checks. One run with no load generator, of both probes:
largest failure delay 0.068 s, largest start delay 0.048 s, smallest 0.002 s, try 9 at 32.921 s.
The schedule probe had start delays of 0.004 to 0.095 s. Then `make check-integration
ONLY=pacer-back-off` passed 10 times in a row on the workstation (4 CPUs), with 4 `yes`
processes under `timeout` and each run at a 1-minute load of 16 or more. No run was lost, also
not to the empty `node_modules` of 19:56 to 20:05: the runs started at 20:12.

| Run | Load at the start (1, 5, 15 min) | Other checks | Largest failure delay (s) | Start delay, smallest to largest (s) | Try 9 after try 1 (s) | Time (s) |
| --- | -------------------------------- | ------------ | ------------------------- | ------------------------------------ | --------------------- | -------- |
| 1   | 16.47, 12.65, 10.52              | yes          | 0.092                     | 0.007 to 0.072                       | 32.969                | 160      |
| 2   | 17.73, 15.07, 11.82              | yes          | 0.096                     | 0.008 to 0.076                       | 33.050                | 156      |
| 3   | 17.19, 15.80, 12.59              | yes          | 0.119                     | 0.008 to 0.099                       | 33.082                | 156      |
| 4   | 16.87, 16.69, 13.48              | yes          | 0.112                     | 0.005 to 0.092                       | 33.011                | 160      |
| 5   | 22.17, 19.25, 14.97              | yes          | 0.081                     | 0.009 to 0.061                       | 32.975                | 167      |
| 6   | 20.36, 19.40, 15.72              | yes          | 0.097                     | 0.008 to 0.077                       | 33.052                | 150      |
| 7   | 19.89, 19.54, 16.33              | yes          | 0.104                     | 0.007 to 0.083                       | 33.010                | 184      |
| 8   | 19.29, 19.77, 17.01              | yes          | 0.103                     | 0.007 to 0.083                       | 32.996                | 161      |
| 9   | 21.05, 20.61, 17.81              | yes          | 0.090                     | 0.003 to 0.069                       | 33.066                | 174      |
| 10  | 23.02, 21.29, 18.51              | yes          | 0.106                     | 0.009 to 0.084                       | 33.027                | 187      |

"Other checks" means that a `make check`, `make lint`, `make bench` or `qa/run.js` of
another agent ran directly before the start of the run. The record does not show if it ran
until the end of the run. Each run counted 9 tries. No start delay was below 0, so no run
showed an early try. The largest failure delay was 0.119 s (limit of the rule 0.25 s), and
try 9 failed at most 33.082 s after try 1 (limit 34.2 s). So by the rule, the 9 tries and
the bound of 0.5 s stay. The start delay is about 0.02 s less than the failure delay: that
is the lock wait, until the lock timeout of 20 ms.

SOP 0021 now has the section "Testing categories" (deterministic, integration, temporal),
and steps 2, 7 and 9 tell how to prove a timing assertion with a counterexample. The lines of
issue #23 in RFC 0035 are in commit d3fc57f: another agent committed them with its own
change.

## Open work

- No test proves the pauses of 20 and 30 ms of the retry. One scenario keeps `@partial` for
  them.
- No test counts the attempts of these wrappers: `log_insert_and_queue_with_retry`,
  `log_insert_and_queue_due_with_retry`, `log_insert_and_queue_batch_with_retry`,
  `concurrent_indexes_schedule_with_retry`, `login_profiles_save_with_retry` and
  `system_settings_change_with_retry`.

## Token use

The estimate of the backlog item was 150k to 300k tokens. The work used about 500k: about
270k for the plan, about 160k for the implementation, and the review. A stop of the login
interrupted the implementation for about 44 hours; the process time of the work was about
2 hours.

The backlog item `consumer-retry-attempt-count` had an estimate of 100k to 200k tokens. The
work used about 205k tokens for the plan, about 120k tokens for the implementation, and
about 40k tokens for the review.
