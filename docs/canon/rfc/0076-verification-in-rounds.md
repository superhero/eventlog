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

2. **Round 1 is in the feature branch.** Then the change goes into a `qa` branch, with a test plan for
   the rounds 2, 3 and 4.
3. **The pending work of the lowest round comes first,** because it has the highest value.
4. **The release comes after round 2.** The rounds 3 and 4 can still run. A patch branch corrects a
   finding from them.
5. **The rounds 3 and 4 run on a server** that is available for some hours of a day. It isolates the
   runs better than the workstation.

## Choices of Claude Code

- **`main` is the release branch.** No database is deployed, so one more branch has no use now. The
  first deployment can add it.
- **Access rights, loss of data and delivery of events stay in the early rounds.** The rule applies
  when the rest has a low value, and there it does not.
- **A row needs a result that can change something.** If not, the plan only grows.

## Cost

A finding comes later, when other work can depend on the change. Small commits and a round 2 on each
day with a merge limit this.

## Open

- The server of the rounds 3 and 4: which machine, and its hours. Until then, the rows wait.
- A target that runs the open rows with no person. Build it when the plan has enough rows.
