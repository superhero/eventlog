# Backlog

This directory holds the open work, with one file for each item.

## Directories

The directories follow the Eisenhower matrix.

> [!NOTE]
> The number prefixes of the directories and the files give the priority, in ascending order.
> The files sort by number, not as text (see "Files").

| Directory             | Urgent | Important |
| --------------------- | ------ | --------- |
| `1-urgent-important/` | yes    | yes       |
| `2-important/`        | no     | yes       |
| `3-urgent/`           | yes    | no        |
| `4-neither/`          | no     | no        |

- **`Urgent`:** something is broken now or blocks other work. A confirmed, low-risk defect
  gets no item: fix it directly (SOP 0005, "Defects").
- **`Important`:** the item makes an impactful improvement to the solution.
- **`Neither`:** keeps deferred ideas for later with the lowest priority.

## Files

- **Name:** the positions, joined with dashes, then the short title:
  `{position}-{short-title}.md`, for example `2-slow-dead-letter-read.md`.
- **Position:** an exact decimal number that gives the order in the directory: `1`, `2`,
  `2.1`, `2.11`. Sort by number, not as text: `2` comes before `10`. A position has no
  leading or trailing zero, because `1.10` is the same position as `1.1`.
- **Subtask:** the positions of its parents, then its own position, for example
  `2-1-research-sql-query-alternatives.md` and `2-2-benchmark-sql-alternatives.md` under
  `2-slow-dead-letter-read.md`. A subtask can have subtasks: `2-1-1-...`. A subtask stays in
  the directory of its item.
- **Short title:** starts with a letter, and stays the same when the item moves.
- **Order:** `make backlog` lists the items in their order. `make lint` checks the names:
  the format, two items at one position, and a subtask with no parent.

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
- **Estimate:**
  - Process time: 20 minutes, and one run that is unknown.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - `make bench-micro STEP=dead-letter-sort SIZES=1`: unknown, 1 run.
  - AI work: 60k to 120k tokens.

| Resource | Configured limit | Expected peak | Observed use |
| -------- | ---------------- | ------------- | ------------ |
| CPU      | 0.5 CPU          | 0.5 CPU       | unknown      |
| RAM      | 1 GiB            | 1 GiB         | unknown      |
| Storage  | none             | 5 GiB         | unknown      |
| Time     | none             | unknown       | unknown      |
| I/O      | none             | unknown       | unknown      |
```

> [!TIP]
> Write each item as a SMART user story: Specific, Measurable, Achievable, Relevant and
> Time-bound.

- **First paragraph:** the story, `As a <role>, I want <goal>, so that <reason>.`
- **Second paragraph:** what is wrong now.
- **`Next step`, `Done when` and `Estimate`:** always necessary. `Done when` gives the
  measure.
- **`Estimate`** (RFC 0064) has two parts. **Process time:** the runtime of each command,
  measured where possible, with its source. For runs at the same time, give the serial time
  and the elapsed time apart. **AI work:** a token range. Record the real token use in the
  RFC or the commit that finishes the item. A value with no record is "unknown". An item
  that plans benchmark runs adds the resource table, as in the example, with the smallest
  allocation that is sufficient. An older item changes to this form when someone works on
  it.
- **`Source`, `Blocked by`, `Blocks`, `Approval`, `Started` and `Stopped`:** only when they
  apply. `Source` links to the files or resources that hold more about the item.
- **`Approval`:** names the operation that needs the approval. When the developer gives
  it, add a link to the statement, or a quote with its date. Without one, the field is no
  approval (SOP 0020).
- **`Started`:** the date of the first commit of work on the item. The work is in progress
  (SOP 0020).
- **`Stopped`:** `<date>, <reason>` of a stop. It replaces `Started` (SOP 0020).
- **`Blocked by` and `Blocks`:** a list of short titles, one on each line. `Blocked by` names
  the items that must be done first, or a condition that must be true. `Blocks` names the
  items that wait for this item. Keep the two sides of a link the same in both files.
- **Notes:** facts that help the next step, below the fields.

## Work by an agent

An agent does decided items alone, with no issue and no new approval. SOP 0020 tells which
items, in which order, and when the agent stops.

## Rules

> [!IMPORTANT]
>
> 1. Give a new or moved item the position with the fewest decimals between its neighbors.
>    Start each decimal level at 1. Use the lowest free position on that level:
>    - _**Example:** After the last item `5`: `6`._
>    - _**Example:** Between `1` and `3`: `2`._
>    - _**Example:** Between `4` and `5`: `4.1`. The next item after `4.1`: `4.2`._
>    - _**Example:** Between `4.1` and `4.2`: `4.11`. Between `4.11` and `4.12`: `4.111`._
>    - _**Example:** Before the first item `1`: `0.1`. Between `4` and `4.1`: `4.01`._
>    - _**Example:** After `1.9`, before `2`: `1.91` to `1.99`, then `1.991`. Between `1.9`
>      and `1.91`: `1.901`._
>    - _**Example:** A subtask between `2-1` and `2-2`: `2-1.1`. Each level of subtasks uses
>      the same rule._

> [!IMPORTANT]
>
> 2. Move or reorder an item with `git mv`. Do not rename the other items.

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
