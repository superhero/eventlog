# SOP 0020: Doing decided backlog work

Serves: ADR A01

## Intent

An agent does decided backlog work alone, with no issue and no new approval. It stops only
for a condition of "Stop conditions". The developer decided this in
[issue #19](https://github.com/superhero/eventlog/issues/19), which consolidates #20
(RFC 0063, "Decided backlog work").

## Classes

Put each item in the first class that applies, from the top. Pending work is not blocked
work.

| Class                         | When                                                                                                 | Blocked |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- | ------- |
| Done                          | `Done when` is true now. Its `Next step` does not change this, also when it asks the developer.      | no      |
| Blocked                       | `Blocked by` names an item that is not done, or a condition that is not true.                        | yes     |
| Waits for an external release | The work needs a release that is not available, for example on RDS.                                  | yes     |
| Needs an approval             | An operation of the list below has no approval, or the item has `Approval: needed`.                  | yes     |
| Needs a decision              | No document records the decision, and its RFC has no options yet.                                    | yes     |
| Waits for the developer       | The next step is an action of the developer, for example a review, or a decision with options ready. | yes     |
| Decided                       | No class above applies.                                                                              | no      |

## Authority

A decision or an approval comes from one of these sources:

- an ADR, an RFC or an SOP
- the `Approval` field of the item, only with a link to the statement of the developer, or
  a quote with its date
- a statement of the developer that names the operation: in the session, or in an issue
  body or a comment that the account `superhero` wrote and that is not an agent comment
  (SOP 0018, "Agent comments")

An agent comment is never an approval.

## Operations that always need a named approval

An accepted design does not give the approval for these operations:

- delete data that is not disposable (below)
- add a cost
- change a deployed or shared system, or use root on a host outside SOP 0019
- install software on a host
- read, write or show a secret
- give a wider privilege, or change a GitHub setting
- push a tag or a `refs/runs/*` reference. Branches have a standing approval (SOP 0022, "Push").

An approval covers the named operation on the named target, one time. Record the link to
the approval in the item or in the RFC.

Data that is not disposable:

- the volumes of the Compose project `eventlog` on the workstation: `make reset` and each
  other target that removes them
- the files in `.agents/benchmarks/`
- all data on sds-01 or another host

A test project that a make test creates and removes, as in `tests/make/targets.feature`, is
disposable.

## Order

1. Do the open issues with `review` first (SOP 0018, "Work cycle"):
   `gh issue list --repo superhero/eventlog --state open --label review`.
2. If an open issue with `review` names an item, do that item next.
3. Then use the order of `make backlog`.

Do one item with work in each cycle: the first item of the class Done or Decided. Step 4
does not count as the item of the cycle.

## Limits

- One cycle: at most 2 hours of process time and 500k tokens of AI work.
- One item: at most two times its estimate. When the estimate has no number, for example
  "unknown", the limit of the cycle applies.
- Do not start a run that cannot finish in the limit. Set `Stopped` (below).

## Steps

1. **Check the state first.** Read the item, its `Source` and the files that it names.
   Put the item in a class.
2. **Done:** record the evidence in the RFC of the item. Remove the item in the same
   commit.
3. **Decided:** do the work with SOP 0005, in the rounds of SOP 0022. Record the result in the RFC
   of the item. Remove the item in the commit that finishes the work.
4. **Needs a decision:** write the options and one recommendation in its RFC, one time
   for each item. Set `Next step: The developer decides ...`. Do not ask again. Then take
   the next item.
5. **Other blocked classes:** make sure that `Approval`, `Blocked by` and `Next step` are
   correct. Then take the next item.
6. **A confirmed, low-risk defect:** fix it directly (SOP 0005, "Defects",
   [issue #7](https://github.com/superhero/eventlog/issues/7)).

## Stop conditions

Stop the work on the item when one of these conditions occurs:

- The work needs a new decision, or an operation of the list above.
- The evidence does not agree with the item.
- A check fails for a cause outside the item.
- The tree has changes of another session.
- Another run uses a CPU of this run, or the run needs the host alone.
- The process time or the AI work goes above a limit of "Limits".

Then commit the finished steps, and set `Stopped`. Correct `Next step`, `Approval` or
`Blocked by`. Never change `Done when` to accept a result.

## Started and stopped work

1. The first commit of work on an item adds `- **Started:** <date>`. The work is then in
   progress. The commit that finishes the work removes the item.
2. A cycle continues an item with `Started` only when its notes tell where to continue.
   Otherwise it skips the item.
3. At a stop, replace `Started` with `- **Stopped:** <date>, <reason>`. Add `Stopped` also
   when the item has no `Started`.
4. A `Started` with no commit for the item in 24 hours is a stop, with the reason "session
   ended".
5. A cycle skips an item with `Stopped`, until the developer changes the item or the reason
   is gone, for example a blocking item is removed. Then remove `Stopped`.

## Record

There is no log file. Each commit that finishes, removes or stops an item has this line in
its body:

```text
Backlog: <short-title>, <done | removed, already done | stopped: reason>
```

- A commit of step 4, or a fix during the work on an item, has no `Backlog` line. Its body
  tells why.
- `git log --grep='^Backlog: '` lists the work that is done, removed or stopped.
- The fields of each item hold its blocked state.
- The agent opens no issue for a backlog item. GitHub stays an intake only.
- The final report of each cycle lists each new `Next step: The developer decides` and
  each new `Stopped`. `make backlog` and the `Next step` fields show all open decisions.
- This SOP adds no label and no privilege.
