# SOP 0020: Doing decided backlog work

Serves: ADR A01

## Intent

An agent does decided backlog work alone, with no issue and no new approval. It stops only
for a real blocker. The developer decided this in
[issue #19](https://github.com/superhero/eventlog/issues/19), which consolidates #20
(RFC 0063, "Decided backlog work").

## Classes

Put each item in one class. Pending work is not blocked work.

| Class                         | When                                                                         | Blocked |
| ----------------------------- | ---------------------------------------------------------------------------- | ------- |
| Done                          | `Done when` is true now.                                                     | no      |
| Decided                       | A document records the decision, and each operation of the work is in scope. | no      |
| Needs a decision              | No document records the decision.                                            | yes     |
| Needs an approval             | An operation of the list below has no approval.                              | yes     |
| Waits for an external release | The work needs a release that is not available, for example on RDS.          | yes     |
| Blocked by an item            | `Blocked by` names an item that is not done.                                 | yes     |

## Authority

A decision or an approval comes from one of these sources:

- an ADR, an RFC or an SOP
- the `Approval` field of the item
- a statement of the developer that names the operation: in an issue body, in a comment of
  the developer, or in the session

The comments of the agent are never an approval. The agent and the developer use the same
GitHub login, so the login does not show who wrote a comment.

## Operations that always need a named approval

An accepted design does not give the approval for these operations:

- delete data that is not disposable, for example with `make reset`
- add a cost
- change a deployed or shared system, or use root on a host outside SOP 0019
- install software on a host
- read, write or show a secret
- give a wider privilege, or change a GitHub setting
- push (AGENTS.md)

An approval covers the named operation on the named target, one time. Record the link to
the approval in the item or in the RFC.

## Order

1. Do the open issues with `review` first (SOP 0018, "Work cycle"):
   `gh issue list --repo superhero/eventlog --state open --label review`.
2. If an issue names an item, do that item next.
3. Then use the order of `make backlog`.

Take the first item that is not blocked. Do one item in each cycle.

## Steps

1. **Check the state first.** Read the item, its `Source` and the files that it names.
   Put the item in a class.
2. **Done:** record the evidence in the RFC of the item. Remove the item in the same
   commit.
3. **Decided:** do the work with SOP 0005. Record the result in the RFC of the item. Remove
   the item in the commit that finishes the work.
4. **Needs a decision:** write the options and one recommendation in its RFC, one time.
   Set `Next step: The developer decides ...`. Do not ask again.
5. **Needs an approval, an external release or an item:** make sure that `Approval`,
   `Blocked by` and `Next step` are correct. Then take the next item.
6. **A confirmed, low-risk defect:** fix it directly (SOP 0005, "Defects",
   [issue #7](https://github.com/superhero/eventlog/issues/7)).

## Stop conditions

Stop the work on the item when one of these conditions occurs:

- The work needs a new decision, or an operation of the list above.
- The evidence does not agree with the item.
- A check fails for a cause outside the item.
- The tree has changes of another session.
- Another run uses the host.
- The use is more than two times the estimate.

Then commit the finished steps. Correct `Next step`, `Approval` or `Blocked by`. Never
change `Done when` to accept a result.

## Started work

1. The first commit of work on an item adds `- **Started:** <date>` to the item.
2. A cycle skips an item with `Started`, unless its notes tell where to continue.

## Record

There is no log file. Each commit for an item has this line in its body:

```text
Backlog: <short-title>, <done | removed, already done | stopped: reason>
```

- `git log --grep='^Backlog: '` lists the work that is done, removed or stopped.
- The fields of each item hold its blocked state.
- The agent opens no issue for a backlog item. GitHub stays an intake only.
- This SOP adds no label and no privilege.
