# SOP 0022: Verifying in rounds

Serves: ADR A04, A09, A10

## Intent

Each round takes the most valuable 20 % of the verification that is left, and the development
waits only for the first round (RFC 0076). The rounds 3 and 4 run later, on a server with better
isolation.

## Rounds

| Round | Where                 | What                                                                                                           | It lets the work go to |
| ----- | --------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1     | The feature branch    | `make lint`, the tests of the changed parts, and one short measurement when speed is the reason for the change | `qa`                   |
| 2     | `qa`                  | `make check` for the batch, and the question of each change that has the highest risk                          | `main`, the release    |
| 3     | The server, from `qa` | `make check-deep`, and one run of each benchmark that can change a decision                                    | nothing, it is late    |
| 4     | The server, from `qa` | Repeated runs, exact ratios, large data and rare combinations                                                  | nothing, it is late    |

- **Never late:** the tests of access rights, of the loss of data, and of the delivery of events. A
  change that touches one of them has these tests in round 1.
- **Not late:** a measurement that decides what to build. Do it in round 1, as short as the
  decision permits. When two designs are too near for a short run, take the simpler one.

## Branches

- **Feature branch:** from `qa`, one for each change. Small commits, so that a later finding
  points to one of them.
- **`qa`:** all changes that passed round 1.
- **`main`:** the release branch. It gets only a merge of `qa` that passed round 2, or of a patch
  branch.
- **Patch branch:** `patch/<title>`, from `main`, for a finding of round 3 or 4.

A push of any branch needs the developer (AGENTS.md).

## Steps

1. **Do round 1** on the feature branch.
2. **Write the test plan** in the same branch: a row in [the verification
   plan](../../verification/README.md) for each open check of the rounds 2 to 4. Give the command, and
   the result that is a pass, before the run. Write no row when no result can change what we do.
3. **Merge into `qa`** and start the next change. Do not wait for round 2.
4. **Do round 2** when a batch is ready, at least once on each day with a merge. Use a worktree with
   its own `npm ci`, so that the next change can continue. After a pass, merge `qa` into `main`. When
   it fails, correct it on `qa`, and do round 2 again.
5. **Do the rounds 3 and 4** when the server is available. Take the open row with the lowest round
   first, and the oldest row in a round. A low round has the highest value.
6. **After each round, decide again:** remove each row that can no longer change what we do. The
   reason goes in the commit.
7. **A finding of round 3 or 4:**
   1. Correct it on a patch branch, with a test that fails without the correction.
   2. Do round 1, then `make check` on the patch branch.
   3. Merge it into `main`, then `main` into `qa`.
8. **After a pass,** remove the row. Record a result that decides something in the RFC of the change.

A change of only documents needs `make lint` in round 2, not `make check`.
