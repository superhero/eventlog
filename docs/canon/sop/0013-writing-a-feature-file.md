# SOP 0013: Writing or updating a feature file

Serves: ADR A05, A10

## Intent

The feature files `tests/*.feature` are the specification. The developer reads them to check
that each built behavior, and each outcome of it, is covered. pgTAP tests
(`tests/pgtap/*.sql`) and integration probes (`qa/*.js`) prove the outcomes. No harness runs
these scenarios. The feature files in `tests/sdk/` are different: Vitest runs them, and
`tests/sdk/*.steps.ts` define their steps (RFC 0047). The same applies to `tests/config/`
(`make check-config`, RFC 0059), `tests/make/` (`make check-make` and `make check-make-deep`,
RFC 0059), `tests/portal/` (`make check-portal`) and `tests/chaos/` (`make chaos`, RFC 0057).
Their scenarios need no test tag.

## Steps

1. **Find the file.** Search for the entry point, event or role:
   `grep -ln "consumers_confirm" tests/*.feature`. Add to the file whose `Feature:` covers the
   behavior. Create a file only for a new area. Name it after the area, in kebab case, for
   example `consumer-coordination.feature`. Start it with `Feature:`, an
   `As a` / `I want` / `So that` statement, and a description (step 3).
2. **List the outcomes from the code** before you write. For each new or changed routine:

   ```sh
   grep -nE "RAISE|elog\(ERROR|ERRCODE|CONSTRAINT|pg_notify|log_insert|granted_to" lineage/<file>.sql
   ```

   Each outcome that applies needs a scenario, or a step in one:

   | Outcome           | What the scenario states                                                      |
   | ----------------- | ----------------------------------------------------------------------------- |
   | Success           | the returned value, for example `event_id`                                    |
   | Events appended   | the name, aggregate and body keys of each event                               |
   | State             | the rows that the observer sees                                               |
   | Each rejection    | the SQLSTATE, and the constraint or the message                               |
   | No partial effect | after a rejection: nothing stored and state unchanged                         |
   | Rollback          | the caller's rollback removes the event and its effects                       |
   | Notifications     | who gets one, its payload, and who gets none                                  |
   | Privileges        | the roles that can call it, and SQLSTATE 42501 for the others                 |
   | Normalization     | the stored names are trimmed and lowercased, and the event keeps the original |
   | No-ops            | the calls that succeed and change nothing                                     |
   | Limits and order  | caps, order, locks and waits                                                  |
   | Session isolation | the caller's temporary tables change nothing (ADR C02)                        |

3. **Write shared setup once.**
   - Feature description: what every scenario shares. For example: the isolated database, the
     logins and their roles, the observer's grants, the entry points, and the meaning of
     shorthand steps (`"The writer removes X, E, N" means ...`).
   - `Background:`: the `Given` steps that set the same state for every scenario.
   - Outcomes that another file owns: point to that file, for example
     `Failure diagnostics are covered in failure-diagnostics.feature.` Do not restate them.
4. **Write each scenario.**
   - Title: the outcome, in a few words. Use an imperative ("Reject a caller-supplied
     version") or a statement ("Another login cannot take over a consumer"). Each title is
     unique in its file.
   - `Given` the state before. `When` one action. `Then` and `And` the observable results.
     Use a second `When` only when the outcome is an order of steps, for example confirm and
     then finalize.
   - Group the scenarios of one rule under `Rule:`.
   - Use `Scenario Outline` with `Examples` when only values change. Give each rejection its
     own row and its own error.
   - Write rejections in these forms. Then state what did not change.
     - `Then the call raises SQLSTATE 42501`
     - `Then the call raises SQLSTATE 23514 with constraint "consumers_consumer_group_name_not_empty"`
     - `Then the call raises an error: invalid contract`, when the code sets no SQLSTATE.
       Validation errors from plv8 are an example.
     - `And no event or subscription row is inserted`
   - Write events and aggregates in double quotes: "event queued", "system consumer coordination".
     Write routines, roles, tables, columns and constraints as in the code, without quotes.
   - Put JSON in a `"""json` doc string, or inline when it is short. Write `SQL NULL` or
     `JSON null`. They are different values.
   - Write prose in American spelling (the STE skill). Never change the spelling of a name from the
     code, such as "event finalized".
5. **State outcomes, not implementation.** A step names only what a caller, observer or
   operator can see or set: returned values, rows, events, errors, notifications, privileges
   and report fields. It does not name private helpers, triggers or caches. Test: the step
   stays true after a refactor that keeps the behavior. Privileges that name a routine are
   outcomes.
6. **Tag each scenario with its test.** Put the tags on the line above `Scenario:` or
   `Scenario Outline:`. SOP 0021 tells how to write the test.

   | Tag             | Meaning                                                         |
   | --------------- | --------------------------------------------------------------- |
   | `@pgtap:<name>` | `tests/pgtap/<name>.sql` proves it                              |
   | `@qa:<name>`    | `qa/<name>.js` proves it: a probe or a benchmark runner         |
   | `@partial`      | with a test tag: the test proves the scenario except some steps |
   | `@untested`     | it is built, but no test proves it yet                          |
   | `@planned`      | it is not built yet                                             |

   ```gherkin
   @pgtap:queue-events
   Scenario Outline: Only a publication appends queue events
   ```

   - A tag on `Rule:` covers each scenario under it. A tag on `Feature:` covers the whole
     file. Use them only when that is true, for example `@qa:capacity` on
     `event-capacity.feature`.
   - Partly proven scenario: add `@partial` to its test tag, and a comment above the tags
     that names the steps the test does not check:
     `# Not checked: that no consumer is notified.`
   - Partly built behavior: tag the built outcomes with their tests, and tag the rest
     `@planned`. Never put both in one scenario. Never write in prose that something is not
     built, because the prose goes stale.
   - For each pgTAP assertion or probe check that you add, find the scenario that states its
     outcome. The assertion's description, such as `'each release is an event released'`,
     names the outcome. If no scenario states it, write one.
7. **Update what changed.**
   - Changed behavior: change its scenarios, the description and the shorthand definitions.
   - Removed behavior: delete its scenarios, its sentences in the description, and the
     pointers to it in other files.
   - A value that other documents cite: find them with `grep -rn "<name>.feature" docs`. For
     example, SOP 0006 cites the limits in `event-latency.feature`, and SOP 0010 cites the
     notification payload in `event-publishing.feature`. Change them in the same commit.
8. **Benchmark features** (`event-latency`, `event-capacity`, `schema-validation-latency`)
   specify how a measurement is made and when its result is valid.
   - They hold no pass threshold and no measured result. Results go in an RFC (SOP 0006).
   - Their validity limits are provisional. Change a limit in the feature and in SOP 0006
     together, before a run, and record the reason in an RFC. Never change a limit after a
     run to accept its result.
   - `make bench` runs `event-capacity` (`@qa:capacity`), and `make bench-micro` runs the
     isolated rule of `event-latency` (`@qa:microbench`). `make bench-latency` runs the
     paired-window rule of `event-latency` and all of `schema-validation-latency`
     (`@qa:latency`). `make check` runs none of them.
9. **Check the coverage:** `make lint`. It lists each tag that names no test, each scenario
   without a tag, and each pgTAP file or probe in `qa/integration.js` that no scenario
   names. Fix each finding. Each `@untested` scenario, and each `@partial` step, is a gap: name it
   in the commit message. List the gaps with `grep -nE -B1 -A1 '@(untested|partial|planned)' tests/*.feature`.
10. **Commit** the feature file with the behavior it specifies (SOP 0005). Report the pgTAP
    and probe results from `make check`. Report a scenario as specified and tagged, never as
    passing.
