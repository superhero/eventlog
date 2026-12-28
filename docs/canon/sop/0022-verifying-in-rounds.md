# SOP 0022: Verifying in rounds

Serves: ADR A04, A09, A10

## Intent

Each round takes the most valuable 20 % of the verification that is left. The release waits only for
the rounds 1 and 2 (RFC 0076). The levels 2 and 3 run later, on a server with better isolation.

## Rounds

| Round | Branch           | What                                                                                                           | It lets the work go to |
| ----- | ---------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1     | `feature/{foo}`  | `make lint`, the tests of the changed parts, and one short measurement when speed is the reason for the change | `qa/{foo}/lvl_1`       |
| 2     | `qa/{foo}/lvl_1` | `make check`, and the question that has the highest risk                                                       | `release/{version}`    |
| 3     | `qa/{foo}/lvl_2` | On the server: `make check-deep`, and one run of each benchmark that can change a decision                     | nothing, it is late    |
| 4     | `qa/{foo}/lvl_3` | On the server: repeated runs, exact ratios, large data and rare combinations                                   | nothing, it is late    |

- **Never late:** the tests of access rights, of the loss of data, and of the delivery of events. A
  change that touches one of them has these tests in round 1.
- **A deliberate wait:** we can decide that a feature waits for level 2, or also for level 3, before
  it goes into the release branch. This is an exception. Write `Release waits: <reason>` in the
  `Question` of its row in the verification plan. The feature waits, not the release: the other
  features continue.
- **Not late:** a measurement that decides what to build. Do it in round 1, as short as the
  decision permits. When two designs are too near for a short run, take the simpler one.

## Branches

| Branch              | Starts from                                        | Goes to                                         |
| ------------------- | -------------------------------------------------- | ----------------------------------------------- |
| `main`              |                                                    | Only released versions that passed `make check` |
| `release/{version}` | `main`                                             | `main`, when the version is done                |
| `feature/{foo}`     | `main`, or the branch that has what it needs       | The release branch, after level 1               |
| `patch/{foo}`       | The open release branch, or `main` if none is open | The release branch, after level 1               |
| `qa/{foo}/lvl_{n}`  | The commit that waits for the check of the level   | Nowhere: delete it after the check              |

- `{foo}` is the same name in all branches of one change.
- A `qa` branch that exists is a check that waits. `git branch --list 'qa/*/lvl_1'` shows level 1.
- Do not make a branch `qa` or `qa/{foo}`. Git cannot keep it together with `qa/{foo}/lvl_1`.
- A feature starts from the open release branch when it needs a change that `main` does not have yet.
- Do not start a branch from a `qa` branch, and do not commit on one.

## Push

The developer decided on 2026-12-27 to push after each commit, on each branch.

- Push with `git push -u origin <branch>` immediately after a commit, a merge or a new branch of the
  table.
- After a rebase of a `feature` or `patch` branch, use `git push --force-with-lease`. Never force
  `main` or a release branch.
- When a branch is deleted, delete it on GitHub also: `git push origin --delete <branch>`.
- A push starts the workflow of GitHub. It does not replace `make check` in level 1, because the
  workflow has fewer checks.
- This approval is for the branches of the table. A tag, a `refs/runs/*` reference or a different
  branch needs the developer.

## Steps

1. **Do round 1** on the feature branch.
2. **Write the test plan** in the same branch: a row in [the verification
   plan](../../verification/README.md) for each open check of the levels. Give the command, and the
   result that is a pass, before the run. Write no row when no result can change what we do.
3. **Rebase on the release branch,** at its latest commit, and do the tests of round 1 again:

   ```sh
   git rebase release/{version} feature/{foo}
   ```

   For a feature that started from a different feature, first merge that feature into the release
   branch. Then move only the commits of the second feature. `{old}` is the commit of the first
   feature that the second one started from:

   ```sh
   git rebase --onto release/{version} {old} feature/{foo}
   ```

4. **Do level 1:** make `qa/{foo}/lvl_1` at this commit, and run `make check` in a worktree with its
   own `npm ci`, so that the next change can continue. When it fails, correct the feature branch and
   go back to step 1.
5. **Merge into the release branch** with `git merge --no-ff`, only when this command gives exit
   code 0. It shows that the feature has the latest release branch in it:

   ```sh
   git merge-base --is-ancestor release/{version} qa/{foo}/lvl_1
   ```

   If not, a patch or a feature came first. Go back to step 3. Thus the release branch always has
   the same content as the last commit that passed `make check`. After the merge, delete the feature
   branch and its level 1 branch.

6. **Finish the version:** merge the release branch into `main` with `git merge --no-ff`, and delete
   the release branch. The levels 2 and 3 of its features can still be open.
7. **Do the levels 2 and 3** when the server is available, on `qa/{foo}/lvl_2` and `qa/{foo}/lvl_3`.
   Take the lowest open level first, and the oldest row in a level. A low level has the highest value.
8. **After each level, decide again:** remove each row that can no longer change what we do. The
   reason goes in the commit.
9. **A finding of level 2 or 3:** correct it on `patch/{foo}`, with a test that fails without the
   correction. Then do the steps 1 to 5. If no release branch is open, make one for the next patch
   version. If the correction cannot wait for the open version, release it alone from `main`, then
   merge `main` into the open release branch.
10. **After a pass,** remove the row on the next feature or patch branch. Record a result that decides
    something in the RFC of the change.

A change of only documents needs `make lint` in level 1, not `make check`.
