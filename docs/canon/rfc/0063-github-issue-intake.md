# RFC 0063: GitHub issue intake

2026-12-14 · Developer and Claude Code · Outcome: Accepted, SOP 0018. Decided backlog work
2026-12-16, SOP 0020

## Job

[Issue #1](https://github.com/superhero/eventlog/issues/1) proposes that GitHub issues are
an intake for findings, proposals and review feedback. They are not a second backlog. Each
issue goes through the usual process (an RFC where it helps), gets a recorded decision, and
then closes. The issue asks for issue types, decision labels and a documented workflow. The
developer asked for a review of the types, the label descriptions and the label colors.

## Findings

1. **Custom types are possible on a personal account.** GitHub supports issue types for
   repositories that a user owns ([managing issue types][types]). The repository shows the
   three default types: Task, Bug and Feature.
2. **Types belong to the account, not to the repository.** All repositories of the account
   get the same types. The docs show no override for each repository. A disabled type stays
   on its issues, but nobody can select it.
3. **Limits.** Up to 25 types. Each type has a name, a description and a color. The color
   is one of 8 names: gray, blue, green, yellow, orange, red, pink, purple. Eight types
   can each have a different color.
4. **Setup.** In the UI: profile, Settings, Planning, Issue types, Create new type. With the
   API: `POST /user/issue-types` ([REST][rest]). The API needs a token with the `user`
   scope. The token of `gh` here does not have it (`repo`, `workflow`, `gist`, `read:org`,
   `admin:public_key`).
5. **Issue forms can set the type.** A form in `.github/ISSUE_TEMPLATE/` has a top-level
   `type:` key and a `labels:` key ([form syntax][forms]). The issue forms are in public
   preview. GitHub ignores a type that someone without push access sets through the API.
6. **The decision labels exist** (`review`, `accepted`, `rejected`, `deferred`). They have
   no description, and all have the default gray.
7. **The default labels overlap.** `bug`, `enhancement` and `documentation` repeat types.
   `wontfix` and `invalid` repeat `rejected`. GitHub can close an issue as a duplicate
   without a label. Only issue #1 has a label now, so a removal loses nothing.

[types]: https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/managing-issue-types
[rest]: https://docs.github.com/en/rest/users/issue-types
[forms]: https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/syntax-for-issue-forms

## Proposal

### Issue types

The three defaults stay as GitHub gives them. Each new type gets a description and its own
color.

| Type          | Color  | Description                                                |
| ------------- | ------ | ---------------------------------------------------------- |
| Bug           | red    | An unexpected problem or behavior                          |
| Feature       | blue   | A request, idea, or new functionality                      |
| Task          | yellow | A specific piece of work                                   |
| Proposal      | purple | A change to the behavior or to the design.                 |
| Research      | pink   | An investigation, an experiment or a benchmark.            |
| Refactoring   | orange | A change to the structure, with no change to the function. |
| Documentation | gray   | A change to the documentation.                             |
| Methodology   | green  | A change to the process, the standards or the conventions. |

- Red marks a defect, as in the default type.
- Issue #1 changes the process, so it gets the type Methodology. The type replaces the
  "Feature:" prefix in its title.

### Decision labels

Each issue has one decision label at a time. The colors come from the practice below.

| Label      | Color     | Description                                    |
| ---------- | --------- | ---------------------------------------------- |
| `review`   | `#FBCA04` | Waits for a decision, or is in review.         |
| `accepted` | `#0E8A16` | Accepted. The RFC or the backlog has the work. |
| `rejected` | `#B60205` | Rejected. The issue or the RFC gives why.      |
| `deferred` | `#D3E2F0` | The decision waits for a later time.           |

- The names also show the meaning, so a reader who cannot see red and green does not need
  the colors.
- A close with `accepted` uses the GitHub reason "completed". A close with `rejected` uses
  "not planned".

### Default labels

Remove `bug`, `enhancement`, `documentation`, `wontfix`, `invalid`, `duplicate` and
`question`. Keep `good first issue` and `help wanted`, because GitHub uses them to show
work to new contributors. Keep `accessibility`, because it marks an area across all types.

### Setup

1. The developer gives the token the `user` scope: `! gh auth refresh -h github.com -s user`.
2. Create the five types and set the description and the color of each type, with
   `gh api /user/issue-types`.
3. Set the descriptions and the colors of the labels with `gh label edit`, and remove the
   labels in the list above with `gh label delete`.
4. Add one issue form for each type in `.github/ISSUE_TEMPLATE/`. Each form sets its type
   and the label `review` (revised by issue #19: no label). `config.yml` turns off blank
   issues.
5. Write SOP 0018, "Handling a GitHub issue": the workflow of issue #1, the tables above,
   and the commands. AGENTS.md gets one line that names the SOP.
6. Give issue #1 the type Methodology, and remove "Feature:" from its title.

## Practice

There is no standard for the colors of types or decision labels. These are the common
practices, applied above:

- **Red is a bug.** The GitHub default label `bug` (`#d73a4a`) and the Kubernetes
  `kind/bug` (`#e11d21`) are red. So is the type Bug.
- **The default types stay as GitHub gives them,** with their colors and descriptions.
  Users of GitHub know them.
- **A decision label uses a status color.** Kubernetes uses gray for `needs-triage`, green
  for `triage/accepted`, yellow for `priority/backlog` and pale blue for
  `lifecycle/frozen` ([labels.yaml][k8s]). Here `review` is yellow, as GitHub shows work
  that waits, and `deferred` is pale blue, as a frozen issue. `accepted` is green and
  `rejected` is red.
- **The types match the commit types where they can.** The commits use Conventional
  Commits: Bug is `fix`, Feature is `feat`, Refactoring is `refactor`, Documentation is
  `docs`. CPython has the type labels `type-bug`, `type-feature` and `type-refactor`
  ([devguide][py]). Proposal, Research and Methodology are this project's own.
- **Labels with a prefix** (`kind/`, `type::`, `C-`) are not necessary. Native types do
  that work.

[k8s]: https://github.com/kubernetes/test-infra/blob/master/label_sync/labels.yaml
[py]: https://devguide.python.org/triage/labels/

## Decisions

The developer accepted D1 to D5 on 2026-12-14, with the colors of the practice above.

- **D1: Account-wide types.** The five new types also show in all other repositories of
  the account. Recommendation: accept, because the names are general.
- **D2: Colors and descriptions.** As in the two tables. Recommendation: accept.
- **D3: Default labels.** Remove the seven labels in the list. Recommendation: accept.
- **D4: Issue forms.** Add one form for each type, with the type and `review` set.
  Recommendation: accept, so no issue starts without a type and a label. Revised on
  2026-12-16 by issue #19: the forms set no label ("Decided backlog work").
- **D5: Where the setup lives.** A one-time setup with `gh` commands in SOP 0018, or a make
  target that applies a file of labels and types. Recommendation: the SOP. The types belong
  to the account, not to the project, and the setup runs once.

## Setup (2026-12-14)

The developer gave the token the `user` scope. The defaults were Task yellow, Bug red and
Feature blue, as expected. The five types are created, and issue #1 has the type
Methodology. The issue forms work after the next push.

## Decided backlog work (2026-12-16)

**Job.** [Issue #19](https://github.com/superhero/eventlog/issues/19) consolidates
[#20](https://github.com/superhero/eventlog/issues/20). It asks that an agent does decided
backlog work alone, with no new issue and no new approval for each task. The reset of the
local database (RFC 0058) is the example.

**Findings:**

1. **The loop is one recurring prompt.** One Claude Code session on the workstation runs
   it every hour at :07. The loop handles the open issues with `review` (SOP 0018).
2. **The GitHub login is not an authority marker.** The agent and the developer use the
   same login. Only the text of a comment shows who wrote it.
3. **SOP 0018 step 1 added `review` to an issue with no label, and each form set `review`
   (D4).** Issue #19 says that only the developer gives `review`. The repository is public,
   so any person can open a form issue.

**Decision:**

- SOP 0020 holds the policy. It gives the classes, the authority, the operations that
  always need a named approval, the order, the limits, the stop conditions and the record.
- SOP 0018 step 1 adds no label to a draft. Its section "Work cycle" names the steps of the
  loop.
- The forms set no label (revises D4). The loop takes only the issues with `review` that
  the account `superhero` opened. The first line of each agent comment is `Agent:` (SOP
  0018, "Agent comments"). The forms change after the next push. Until then, the author
  condition is the gate.
- No new label, no new privilege and no log file. The `Backlog:` line in the commit body is
  the record: `git log --grep='^Backlog: '`.
- The main agent of the session changed the loop prompt. It is a cron job of the session,
  every hour at :07. The job is local to the session and expires after 30 days, so a
  restart of the session needs the same prompt. The full prompt (2026-12-16) is:

  > check github for issues that are open for review and plan them using fable 5.2 on high
  > effort, followed by implementation, followed by review using fable 5.2 on high effort
  > to verify the result. ensure you move to accepted and rejected once done, and ensure
  > you don't do any work that already is started by a previous looped session. once done,
  > also pls push. I will be away from computer and comunicate with you through these
  > github issues; so any questions you have must be comunicated as a comment to the issue
  > as a blocker. After the issues, also when none is open, do the decided backlog work as
  > SOP 0020 says.

  "also pls push" is a standing approval of a push at the end of each cycle (SOP 0018,
  "Work cycle").

**First cycle (2026-12-16):** the three cases of issue #19, each checked in the files.

1. **An item with an approval:** `local-database-name`. RFC 0058, "The database name",
   records the decision. The developer approved `make reset` in issue #19. The reset is
   done and verified (RFC 0058, "The local database on the workstation"). The commit
   `docs(rfc): record the reset of the local database` removed the item.
2. **An item that is already done:** `index-builder-group`. Its `Done when` is true: RFC
   0031, "Security fix", records the reserved group, the developer accepted it in RFC 0057
   on 2026-12-09, and chapter 5 of the handbook states it. Its next step asked the
   developer, but `Done when` decides (SOP 0020). The review fixes removed the item, with
   the evidence in RFC 0031. Each other candidate still fails its `Done when`:
   - `tests/sdk/` has no scenario for the notification forms 3 and 4.
   - The calibration is still inline in `qa/microbench.js`.
   - `qa/format.js` has no rule for TypeScript or Svelte.
   - `qa/concurrent-indexes.js` still calls `pg_reload_conf`.
   - `qa/capacity-core.js` gives no validity for each metric.
   - The adapter in `.agents/qa/worker.js` still runs npm.

3. **An item that needs a decision:** `sequential-event-id-build`. The section "Decision"
   of RFC 0056 says "Open", and the item has `Approval: needed`. The cycle did no work,
   asked no new question and did not change the item.

**The next cycle,** in the order of `make backlog` (SOP 0020, "Order"):

1. `github-issue-intake-review` waits for the developer.
2. `hot-path-settings` is blocked by a condition: the first full capacity run on sds-01.
3. `remaining-settings` needs a decision. The cycle writes the options in RFC 0058 one
   time. This step does not count as the item of the cycle.
4. `check-deep-after-merge` is decided. It has no `Approval` and no `Blocked by`, and it is
   usual work. It needs a quiet machine and about 40 minutes for one `make check-deep`.

**Claims and drafts on GitHub.** The cycle commented on #19 and #20 at 20:21Z and set their
types. The evidence for the two rules of issue #19 is circumstantial:

- #20 got a claim at 20:21:30Z. It closed as a duplicate at 20:38:49Z, and the developer
  moved the work to #19. The claim on #20 ends with the close. No commit names #20. All the
  work is under #19.
- `review` was removed from #19 at 20:35:18Z and set again at 20:38:50Z. The reset ran one
  time only, after the new label. The commit of the reset is from 20:55:50Z. The work after
  the new label ran under the first claim, with no new claim.
- No open issue is without a label (`gh issue list --state all`, 2026-12-16). So no cycle
  met a draft.

The intake review item has a real test of the two rules in its `Done when`.
