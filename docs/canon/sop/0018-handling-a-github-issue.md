# SOP 0018: Handle a GitHub issue

Serves: ADR A01

## Intent

GitHub issues are an intake for findings, proposals and review feedback (RFC 0063). They
are not a second backlog. The backlog in `docs/backlog/` keeps the priorities, the
estimates and the work. Each issue gets a recorded decision, then it closes.

## Steps

1. **Check the type and the label.** An issue form sets both. If the issue has no type,
   set it (table below). If it has no decision label, add `review`.
2. **Evaluate it.** Use the usual process: an RFC when the issue needs a review or a
   decision, or an existing RFC when it touches one. Link the issue in the RFC.
   Each commit for the issue has the line `Refs #N` in its body, so GitHub shows the commit
   on the issue (SOP 0005, step 6). Do not use `Closes #N`: the decision closes the issue,
   not the push.
3. **Record the decision.** Replace `review` with one decision label. An issue has one
   decision label at a time.
4. **Hand it over.**
   - `accepted`: put the work in the RFC or in `docs/backlog/` (its README). Comment on the
     issue with what was done, the links to the RFC or the SOP, and the commits.
   - `rejected`: comment with the reason, or link the RFC that gives it.
   - `deferred`: comment with the reason. The issue can stay open.
5. **Close it** when the comment of step 4 is there. Use the reason "completed" for
   `accepted`, and "not planned" for `rejected`.

## Issue types

The types belong to the GitHub account, so all repositories of the account have them. Task,
Bug and Feature are the GitHub defaults, with their GitHub descriptions. The issue forms are in `.github/ISSUE_TEMPLATE/`,
one for each type.

| Type          | Color  | Description                                                | Commit type |
| ------------- | ------ | ---------------------------------------------------------- | ----------- |
| Bug           | red    | An unexpected problem or behavior                          | `fix`       |
| Feature       | blue   | A request, idea, or new functionality                      | `feat`      |
| Task          | yellow | A specific piece of work                                   | —           |
| Proposal      | purple | A change to the behavior or to the design.                 | —           |
| Research      | pink   | An investigation, an experiment or a benchmark.            | —           |
| Refactoring   | orange | A change to the structure, with no change to the function. | `refactor`  |
| Documentation | gray   | A change to the documentation.                             | `docs`      |
| Methodology   | green  | A change to the process, the standards or the conventions. | —           |

## Decision labels

| Label      | Color     | Description                                    |
| ---------- | --------- | ---------------------------------------------- |
| `review`   | `#FBCA04` | Waits for a decision, or is in review.         |
| `accepted` | `#0E8A16` | Accepted. The RFC or the backlog has the work. |
| `rejected` | `#B60205` | Rejected. The issue or the RFC gives why.      |
| `deferred` | `#D3E2F0` | The decision waits for a later time.           |

The other labels are `good first issue`, `help wanted` and `accessibility`. Do not add
labels for the type, the priority or the estimate.

## Setup

Do this once, or again when a table above changes.

1. The `gh` token needs the `user` scope to change the types: `gh auth refresh -h
   github.com -s user`.
2. Create a type, or change one with `PUT /user/issue-types/{id}`:

   ```sh
   gh api -X POST /user/issue-types -f name=Proposal -F is_enabled=true \
     -f color=purple -f description='A change to the behavior or to the design.'
   ```

3. Set a label: `gh label edit review --color FBCA04 --description '...'`.
4. Set the type of an issue: `gh api -X PATCH repos/{owner}/{repo}/issues/1 -f type=Methodology`.
