# RFC 0054: Admin portal design

2026-12-04 to 2026-12-07 · Developer and Claude Code · Outcome: accepted as the base of the
portal, wireframes round 2

This RFC records how the admin portal must look and behave. It collects the directions of
the developer from the review of the wireframes. [RFC 0051](0051-admin-portal.md) holds the
architecture, the tools and the build steps. [RFC 0053](0053-sortable-dead-letter-list.md)
holds one database change for the dead letter list.

The wireframes are in the git-ignored `.agents/portal-wireframes-r2/`. Round 1 stays as a
reference only.

## Method (developer)

- The developer directs the design step by step. Each screen grows from a bare base.
- Add no policy, help text or feature that the developer did not ask for. Examples that the
  developer removed: a session time limit, a note about stored passwords, metrics that
  nobody asked for, and a "handled pending" state.
- The portal covers the full system, not only the reads. Everything goes through the SDK
  (RFC 0051).
- When a screen needs data that the database does not give, record the gap (see "Database
  gaps"). Do not remove the feature because of the gap.
- **Security first.** If a design has a security problem, the portal does not do it. There
  is no discussion about this.

## Tools (developer, 2026-12-07)

| Part             | Tool           |
| ---------------- | -------------- |
| Frontend library | Svelte         |
| Charts           | Apache ECharts |
| Frontend tests   | Playwright     |

- **Svelte.** The browser part renders the pages. Thus the server part is a JSON API over
  the SDK (option B of RFC 0051, with Svelte in place of React or Preact).
- **Apache ECharts.** Each chart of the Overview uses ECharts. The chart rules below apply
  to its options: the colors, the heights and the full rows.
- **Playwright.** The tests of the browser part. The server part keeps its Vitest features
  (RFC 0051).
- **JSON view.** The reference components are Svelte, under AGPL-3.0. The portal still
  takes only their behavior, unless the developer decides to reuse the files.

## Layout (developer)

- **Frame.** The top bar crosses the full width. The menu on the left has the same header
  height, so the menu and the top bar meet. The menu stays apart from the main area.
- **Header titles.** The title in the menu header and the title in the main header use the
  same font style.
- **Menu.** The items, in this order: Overview, Aggregates, Consumers, Dead letters,
  Projections, Logins.
  - Each item has an icon to its left, in an icon column. A line from the top to the bottom
    separates the icon column from the labels.
  - The selected item is cyan, and its icon is also marked as selected.
  - The event log has its own icon in the menu header.
- **User menu.** The top bar shows the login name with a user icon, as a dropdown. The
  dropdown has Profile and Sign out, each with an icon to its left, and a separator line.

## Style (developer)

| Item         | Rule                                                                                                                                                                                                                                            |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Theme        | Dark, from black up. The frame is darkest. The content gets lighter toward the front.                                                                                                                                                           |
| Layers       | Frame `#000`, icon column `#0c0c0c`, content `#0a0a0a`, surface `#131313`, control `#1a1a1a`, raised `#222`.                                                                                                                                    |
| Accent       | Neon cyan `#00e5ff`, with black text on it. Later accents are other neon colors that match it.                                                                                                                                                  |
| Borders      | None. Areas differ only by their background color.                                                                                                                                                                                              |
| Corners      | A radius of 3px on each rounded corner.                                                                                                                                                                                                         |
| Controls     | Buttons, links and other controls are bold.                                                                                                                                                                                                     |
| Icons        | Google Material Symbols, the Rounded set, filled. They are a visual aid.                                                                                                                                                                        |
| Button icons | Each button has an icon. A button on the left has its icon to the left of the text. A button on the right has its icon to the right. Save is `save` (a diskette). Cancel is `cancel` (a circle with a cross). Remove is `delete` (a trash can). |
| Labels       | Field labels use a smaller font than the values.                                                                                                                                                                                                |
| Order        | Each list and each dropdown is in alphabetical order.                                                                                                                                                                                           |
| Dates        | A date comes first, in a mono font and a muted color. The title follows it in the normal text color.                                                                                                                                            |
| Numbers      | Numbers and ages are right-aligned.                                                                                                                                                                                                             |

## Patterns (developer)

- **Search.** The search field and its button are on one line, with no space between
  them. The button is the end of the field, as one control.
- **Expandable rows.** Each list uses rows that open in place (a summary and its details).
  The Dead letters screen, the Logins screen and the other lists use the same pattern.
- **Create at the top.** Each create action is one expandable row at the top of its list,
  in a different color, never at the bottom and never also inside an open row. A list can
  have 100 rows, so the user must not scroll down to add one.
- **Sortable columns.** A list with several fields shows them as columns with titles, not
  as a cloud of tags. Each column title is a button that sorts the list. One column sorts
  at a time, in ascending or descending order. The sorted column shows an arrow. The other
  columns show a neutral icon.
- **Pagination.** A list that can have thousands of rows, such as the roots, has pages,
  with Previous and Next and the range of rows shown.
- **Selects.** A select field has space on its right for the arrow.
- **Same column size.** Input fields in one form row have the same width.
- **JSON values.** A schema or an event body uses a JSON view: a header bar with wrap and
  copy, and a tree with a fold control on each object and array.

## Charts (developer)

- **Colors.** A chart about aggregates gives each aggregate its own color, the same on each
  chart: order `#3987e5`, parcel `#d95926`, payment `#199e70`. A chart that is not about
  aggregates uses cyan.
- **Rows.** Two panels in one row have the same height. A chart fills the height of its
  panel, with no empty space below it.
- **Full rows.** The time-based charts below the first two rows take the full width.
- **Line charts.** The growth of the log and the size of the projections are filled line
  charts. The projection sizes are stacked, with one color for each projection.

## Screens (developer)

### Sign-in

- Login and password fields, and a Sign in button.
- The card has a header and a footer with their own background color, and with the same
  height.

### Overview

The Overview shows mainly statistical charts:

| Chart                                      | Content                                                                                                                                       |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Events last 7 days                         | Grouped columns: the events of each aggregate, each day.                                                                                      |
| DLQ last 7 days                            | A donut: the dead letters, by aggregate.                                                                                                      |
| Events last 7 days - Diff from former week | Columns around 0 %: the change of each aggregate, each day, compared with the same day of the former week.                                    |
| DLQ last 7 days - Diff from former week    | A donut of the former week, below the first donut. The center shows the change in percent, and the legend shows the change of each aggregate. |
| Events and consumer groups, last 7 days    | For each day: all events, the events that at least one consumer group reacts to, and the events that more than one consumer group reacts to.  |
| Time to assignment                         | A table for each aggregate, event and consumer group, with p50 and p95 and a small trend line. It sorts by p95, the slowest first.            |
| Pace use, last 7 days                      | For each paced consumer group: the peak use compared with its limit.                                                                          |
| Log growth per week                        | A filled line of the growth each week, and the current size of the log.                                                                       |
| Projection sizes                           | Stacked filled lines, one for each projection, and the total size.                                                                            |

The events chart and the DLQ donut are one row. The two diff charts are the second row.

### Aggregates

- An aggregate exists only through its contracts. Thus the screen has no "create
  aggregate". The create action is "Register contract".
- **Terms.** A contract is the contract for an event. An event is a record in the log that
  fulfills its contract (ubiquitous language).
- **Register contract.** Aggregate and Event are each a dropdown of the existing names that
  also takes free text for a new name. The format defaults to avro. The schema uses the
  JSON view.
- **An aggregate row** shows the number of contracts. When open, it shows:
  - **Contracts.** One row for each event, grouped by contract name. The row shows the
    latest version and its format, not a version count. A dropdown selects another
    version, with the latest as the default.
  - **Roots.** The roots of the aggregate, with the columns Root, Last event, Created and
    Updated, in root order. Each root links to its timeline. The list has pages, because an
    aggregate can have many thousands of roots. The developer removed the sort by Created
    and Updated, and the number of roots, for a cheaper projection (RFC 0055, 2026-12-07).

### Consumers

- The menu item is "Consumers". The screen lists the consumer groups.
- **Register subscription** at the top: consumer group, aggregate, event, version and pace.
- **Pace.** A dropdown with "No limit" and "Limited". "Limited" uses two fields: Limit (the
  number of events) and Seconds. The developer tried a switch and rejected it.
- **A consumer group row** shows "paced" when it has a pace. When open, it shows:
  - **Subscriptions**, each with Remove.
  - **Pace**, as an expandable row with the same fields.
  - **Consumers online**: the consumer ID and the login of each online consumer, with
    Unregister. "Online" is the domain word (ADR E02, SOP 0010).

### Dead letters

- **Filters** on one row: consumer group, aggregate, and state (open or handled).
- **Columns:** Age, Aggregate, Root, Event, Consumer group. Each column sorts in both
  directions (RFC 0053). Age is right-aligned and sorts the oldest first by default.
- **The root** is always shown, and links to the timeline of that aggregate and root.
- **An open row** shows the steps of the queued event: Published, Assigned (with the
  consumer), Confirmed and DLQ (with the reason), each with its time and the delta to the
  step before. Then the event body in the JSON view, and Handle.
- **Term.** The step at which a queued event became a dead letter is "DLQ", not "dead
  lettered". The ubiquitous language defines "dead letter queue (DLQ)".

### Timeline

- The events of one aggregate and root, in a vertical line, the oldest first.
- Each event shows its time, the delta to the event before, the event, the version and the
  event ID. A dead letter has a "dead letter" tag. An open event shows its body.
- A search field filters the events.

### Projections

- **Term.** A projection is the state of a table that defined triggers on the log derive
  from the events (ubiquitous language). It is a key part of the architecture.
- **The list** has the columns Projection, Queries, last 7 days, and p95.
- **An open projection** shows:
  - The description of the table.
  - The events whose triggers change the table, with the trigger name and the action
    (insert, update or delete).
  - The tables below, each with its kind as the title of its first column:

    | Table        | Columns                                                             |
    | ------------ | ------------------------------------------------------------------- |
    | Columns      | Column, Type, Not null. The column name comes first, then the type. |
    | Primary key  | Primary key, Columns                                                |
    | Foreign keys | Foreign key, Columns, References                                    |
    | Indexes      | Index, Columns, Method, Unique                                      |
    | Constraints  | Constraint, Type, Definition                                        |

- **Mapping.** The developer wants to see how each event field maps to a column, with its
  type cast. This is hard to get, so the screen does not show it for now.

### Logins

- A search, and a list of the logins. Each row shows the login and its permission roles.
- **Create login** at the top: the login, a generated password and the permission roles.
- **An open login** shows its permission roles, Generate password and Remove login.
- **Permission roles** are on/off switches with small labels. An active switch is cyan,
  with a dark knob. An inactive switch has the same shape, in gray.

### Profile

- The user dropdown links to the Profile.
- The fields are stacked in one column: Login, Name, Title, Email.
  - The login is the identity of the user. It cannot change, so the field is read-only.
  - The title is free text, for example "System", "Developer" or "CTO".
- **Roles.** The permission roles of the user, read-only. The user sees them but cannot
  change them.
- **Password.** Current password, and a new password.

## Passwords (developer)

- A user never chooses a password. The portal only generates it, as a very long text.
- The new password is hidden, as in each password field. An eye button shows it only when
  the user asks.
- The user can copy the password or download it as a file.
- Each password field has the eye button, also the current password. The eye buttons are
  aligned below each other.
- The same rules apply to Create login and Generate password on the Logins screen.

## Database gaps (Claude Code)

The screens need these reads and changes. The database or the SDK does not have them yet.
They extend step 3 of RFC 0051.

| Screen       | Gap                                                                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview     | Event counts for each aggregate and day. An index or a projection keeps this fast.                                                                                            |
| Overview     | Dead letter counts for each aggregate and week.                                                                                                                               |
| Overview     | The number of consumer groups that each event reaches.                                                                                                                        |
| Overview     | p50 and p95 of the time to assignment, for each aggregate, event and consumer group.                                                                                          |
| Overview     | The use of each pace, compared with its limit.                                                                                                                                |
| Overview     | The size of the log and of each projection (`pg_total_relation_size`), and a sample each week, for example with pg_cron.                                                      |
| Aggregates   | A list of the contracts and their versions.                                                                                                                                   |
| Aggregates   | A list of the roots of an aggregate, with keyset pages, not offsets, because of the size. Built: in root order, without the sort by time and the count (RFC 0055).            |
| Consumers    | A list of the consumer groups, their subscriptions, their paces and their online consumers.                                                                                   |
| Consumers    | Unregister another consumer (ADR B05 lets a consumer act only on its own connection). Built: `consumers_unregister_other_with_retry` (RFC 0051).                              |
| Dead letters | The root in the dead letter read, and a sort by each column (RFC 0053).                                                                                                       |
| Dead letters | Handle a dead letter from the portal. Built: any connection can handle a dead letter (RFC 0051).                                                                              |
| Timeline     | A read of the events of one aggregate and root.                                                                                                                               |
| Projections  | The description (`COMMENT ON`), the triggers (`pg_trigger`), the columns, keys, indexes and constraints from the catalog.                                                     |
| Projections  | The number of queries and the p95 latency for each table. `pg_stat_statements` counts by statement, not by table, and gives no percentiles. The portal needs its own samples. |
| Projections  | The mapping from event fields to columns, later. It needs the function source, or a declaration as data.                                                                      |
| Profile      | Storage for name, title and email. Built as the event "login profile saved" with a projection (RFC 0051).                                                                     |
| Profile      | Change the own password through an SDK function.                                                                                                                              |

## Open questions

1. Svelte alone with Vite, or SvelteKit? Claude Code recommends Svelte with Vite, because
   the server part is already the Node.js API over the SDK.
2. Does the Sign-in password get an eye button?
3. Does "Last event" in the roots list keep its name?
4. Does the DLQ diff show a percent or a count?
5. The pace of a new subscription: "No limit" by default?
6. Does the contract form get a "Major change" field?
