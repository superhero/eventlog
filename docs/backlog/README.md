# Backlog

This directory holds the open work, with one file for each item.

## Directories

The directories follow the Eisenhower matrix.

> [!NOTE]
> The number prefixes of the directories and the files give the priority, in ascending order.

| Directory             | Urgent | Important |
| --------------------- | ------ | --------- |
| `1-urgent-important/` | yes    | yes       |
| `2-important/`        | no     | yes       |
| `3-urgent/`           | yes    | no        |
| `4-neither/`          | no     | no        |

- **`Urgent`:** something is broken now or blocks other work. A confirmed, low-risk defect gets no item:
  fix it directly (SOP 0005, "Defects").
- **`Important`:** the item makes an impactful improvement to the solution.
- **`Neither`:** keeps deferred ideas for later with the lowest priority.

## Files

- **Name:** `{NNN}-{short-title}.md`, for example `020-slow-dead-letter-read.md`.
- **`NNN`:** the priority in the directory, with three digits, in steps of 10: `010`, `020`,
  `030`. A new item fits between two items.
- **Subtask:** `{NNN}.{SSS}-{short-title}.md`, for example
  `020.010-research-sql-query-alternatives.md` and `020.020-benchmark-sql-alternatives.md`. A
  subtask has the `NNN` of its item, and `SSS` gives the order of the subtasks, in the same
  steps. It stays in the directory of its item.
- **Short title:** stays the same when the item moves.

---

> [!NOTE]
>
> 1. Write each backlog item as a Markdown file.

> [!NOTE]
>
> 2. Use no heading.

> [!IMPORTANT]
>
> 3. Keep the text short: less is more. Remove each word that adds no value.

```markdown
As an administrator, I want to open the dead letter list in the portal with 100,000 dead
letters, so that I can handle them.

Now the read takes 2 s, and the list stops with a timeout.

- **Source:** [RFC 0000](../../canon/rfc/0000-example.md)
- **Next step:** Measure the read with 10,000 and 100,000 dead letters.
- **Done when:** the read takes less than 200 ms with 100,000 dead letters.
- **Estimate:** 4 hours.
  - 1 hour: fill a test database with 10,000 and 100,000 dead letters.
  - 2 hours: run the benchmark, 5 runs of each size.
  - 1 hour: compare the query plans, and record the results.
```

> [!TIP]
> Write each item as a SMART user story: Specific, Measurable, Achievable, Relevant and
> Time-bound.

- **First paragraph:** the story, `As a <role>, I want <goal>, so that <reason>.`
- **Second paragraph:** what is wrong now.
- **`Next step`, `Done when` and `Estimate`:** always necessary. `Done when` gives the
  measure. `Estimate` gives the total time, and one line for each part of the work.
- **`Source`, `Blocked by`, `Blocks` and `Approval`:** only when they apply. `Source`
  links to the files or resources that hold more about the item.
- **`Blocked by` and `Blocks`:** a list of short titles, one on each line. `Blocked by` names
  the items that must be done first. `Blocks` names the items that wait for this item. Keep
  the two sides of a link the same in both files.
- **Notes:** facts that help the next step, below the fields.

## Rules

> [!IMPORTANT]
>
> 1. Place a new or moved item at the middle of the numbers around it, rounded down:
>    - _**Example:** Between `010` and `020`: `015`._
>    - _**Example:** Between `010` and `015`: `012`._
>    - _**Example:** Before the first item `010`: `005`._
>    - _**Example:** After the last item `030`: `040`._

> [!IMPORTANT]
>
> 2. Move or reorder an item with `git mv`. When no number is free, renumber the directory in
>    steps of 10.

> [!IMPORTANT]
>
> 3. Remove the file in the commit that finishes or drops the work. Remove its short title from
>    the `Blocked by` and `Blocks` lists of the other items.

> [!IMPORTANT]
>
> 4. Do not link to a backlog item from other documents, because its path changes.

> [!IMPORTANT]
>
> 5. To find the items of an ADR, an RFC or an SOP, search for its ID, for example
>    `grep -rl 'RFC 0059' docs/backlog/*/`.
