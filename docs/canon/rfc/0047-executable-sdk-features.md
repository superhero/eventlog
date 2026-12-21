# RFC 0047: Executable feature files for the SDK

2026-11-29 · Developer and Claude Code · Outcome: accepted, built

## Problem

- The SDK had one integration probe, `qa/sdk.js`, and a feature file without a harness
  (`tests/sdk.feature`). The scenarios and the test were two texts that could drift apart.
- The developer asked for Vitest with Gherkin feature files.

## Decisions

- **Developer:** test the SDK with Vitest and Gherkin feature files.
- **Claude Code:**
  - The feature files in `tests/sdk/` are the tests. `quickpickle` turns each scenario into
    a Vitest test, and `tests/sdk/*.steps.ts` define the steps in TypeScript.
  - `make check-sdk` runs them. The compiler checks the steps first. `make check` runs it.
  - A global setup starts one disposable PostgreSQL from `build/init`, as
    `make check-integration` does, and creates one login for each client role set
    (`tests/sdk/logins.ts`). The steps get the address through `inject`.
  - The scenarios share the database. Each scenario adds its own suffix to its names, so
    they do not share state, and the feature files can run in parallel.
  - A call that fails, where no Then step checks the error, fails the next call and the
    end of the scenario. So a Given step cannot hide a failure.
  - The suite replaces `qa/sdk.js` and `tests/sdk.feature`.
  - The other feature files in `tests/` still have no harness (ADR A10). Only
    `tests/sdk/*.feature` run.
- **Check that the tests can fail:** Claude Code made two mutations, then removed them. A
  wrong SQLSTATE in a feature failed 1 scenario. `normalizeName` without lowercase failed 2.

## Dependencies (SOP 0012)

| Package              | Job                               | Candidates                                                         | Why this one                                                                                                                                                                                             |
| -------------------- | --------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vitest` 5.0.5       | Test runner                       | Vitest, `node:test`                                                | The developer's standard. It runs TypeScript without a build step. 5.0.5 is the version of the other project. 5.1.2 was 4 days old.                                                                      |
| `vite` 8.3.2         | Transform for Vitest              | None                                                               | A peer dependency of Vitest. Pinned, not left to the tree.                                                                                                                                               |
| `quickpickle` 1.11.2 | Gherkin scenarios as Vitest tests | `quickpickle`, `@cucumber/cucumber`, the fork in the other project | It registers the scenarios as Vitest tests, so one runner and one report. Cucumber is a second runner. The fork adds browser cancellation and CI reports, which this project does not need. MIT license. |

## Review (2026-11-29)

- A failed append clears the event ID, so a later step does not wait for an older event.
- Each steps file imports the world, which defines the parameter type `{login}`.
- The After hook closes the clients also when the check of an unchecked error fails.
- The read step checks that the event has a connection, so null does not equal null.
- The expired list and the dead-letter list are empty for a new group in each case. These
  steps test the call of the SDK, not the queue rules, which the pgTAP tests prove.

## Notification forms 3 and 4 (2026-12-21)

`tests/sdk/consumer.feature` has one scenario for each form (SOP 0010, step 5).

- **Form 3, the names left out:** the root has 9000 bytes, so no form with the names fits.
  The notification has 100 bytes, with its group.
- **Form 4, the groups left out:** the same root, and a consumer in 31 groups, 30 with names
  of 300 characters. The smallest form with this list has 9220 bytes, so the groups are null.
- Each scenario checks the notification as the listener got it. Then it checks the values of
  `completeNotification`, with no confirmation before it: the names, the body, the groups in
  name order, and attempt 1.
- **Check that the tests can fail:** three mutations, then removed.
  - No read of the groups (`groups ??= []`): only the form 4 scenario failed, with
    `UnassignedWorkError`.
  - The names not read from the stored event: the two new scenarios failed with "has no
    names". The scenario of the 9000-byte body passed.
  - A root of 7000 bytes and 20 more groups in the feature text: the first `Then` of each new
    scenario failed, because the names and the groups were in the notification.
- `make check-sdk`: 88 s with 73 tests.
- **Finding:** the groups are null when the list of a consumer does not fit in the smallest
  form. The first seven values do not depend on that list, so null groups can also come with
  the names and the body.

## Not done

- No coverage report of the SDK. `@vitest/coverage-v8` can add it.
