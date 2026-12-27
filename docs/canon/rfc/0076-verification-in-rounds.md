# RFC 0076: Verification in rounds

2026-12-27 · Developer and Claude Code · Outcome: accepted, SOP 0022

## Problem

The verification of a change takes more time than its development. The history of the dead letters
(RFC 0053) shows it: one short measurement gives 1.6 s without the index and 2 ms with it. The
decision needed no more. The runs of the exact costs took more than four hours.

## Decision (the developer, 2026-12-27)

1. **The 80/20 rule, applied again to what is left.** Each round takes 20 % of the effort that is left,
   and gives about 80 % of the result that is left.

   | Round | Total effort | Total result |
   | ----- | ------------ | ------------ |
   | 1     | 20 %         | 80 %         |
   | 2     | 36 %         | 96 %         |
   | 3     | 49 %         | 99.2 %       |
   | 4     | 59 %         | 99.8 %       |

   The numbers are a model, not a measurement of our work.

2. **Round 1 is in the feature branch.** Then the change goes into `qa` branches, with a test plan for
   the rounds 2, 3 and 4.
3. **The pending work of the lowest round comes first,** because it has the highest value.
4. **The release comes after round 2.** The rounds 3 and 4 can still run. A patch branch corrects a
   finding from them.
5. **The rounds 3 and 4 run on a server** that is available for some hours of a day. It isolates the
   runs better than the workstation.
6. **`main` has only released versions that passed `make check`.** Each version has its own release
   branch, which goes into `main` when the version is done. A feature always starts from `main`.
7. **A feature is rebased on the latest release branch before its merge.** Then two features that
   depend on each other can be in one release, and a patch that came first stays in it.
8. **The names of the branches:** `feature/{foo}`, `patch/{foo}` and `qa/{foo}/lvl_{1|2|3}`. Level 1
   is round 2, level 2 is round 3, and level 3 is round 4.

9. **A release does not wait for the levels 2 and 3,** but we can decide that a feature waits for
   them before it goes into the release. This is an exception, with a reason.
10. **Each commit is pushed immediately, on each branch.** Before, each push needed an approval.

## Choices of Claude Code

- **A feature can start from the feature that it needs,** if that one is not in `main` yet. This is
  the only exception to decision 6.
- **`make check` runs after the rebase, not before it.** Then the commit that passed has the same
  content as the release branch after the merge.
- **The first version is 0.1.0.** The project had no version before.
- **Access rights, loss of data and delivery of events stay in the early rounds.** The rule applies
  when the rest has a low value, and there it does not.
- **A row needs a result that can change something.** If not, the plan only grows.

## A feature that needs a different feature

B starts from A, then A gets a correction. A test in a small repository showed the results:

| Case                                                | Result                                        |
| --------------------------------------------------- | --------------------------------------------- |
| A with the correction is merged first, then B       | The correction stays                          |
| B is merged before the correction of A              | B brings the defect into the release          |
| A is squashed into one commit, then B is merged     | A conflict, and a wrong answer brings it back |
| B is rebased on the release that has A, then merged | The correction stays, B has only its commits  |

Git cannot see one case: B can depend on the wrong behavior of A. Thus the tests of B run again after
the rebase.

## Cost

A finding comes later, when other work can depend on the change. Small commits and a round 2 on each
day with a merge limit this.

## Open

- The server of the rounds 3 and 4: which machine, and its hours. Until then, the rows wait.
- A target that runs the open rows with no person. Build it when the plan has enough rows.
