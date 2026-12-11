# RFC 0050: Overview slides

2026-12-03 to 2026-12-04 · Developer and Claude Code · Outcome: open, first version built

## Goal

- Slides that give the overall picture of the system quickly, and that are interesting and
  easy to look at.
- Two levels of detail. Level 1 is one slide that shows all components. Level 2 has one
  slide for each component. There is no deeper level.
- The theme is a ledger: an append-only chain of events, like a blockchain without the
  blocks.
- The slides are in `docs/overview/`. `README.md` shows them in order.

## Decisions (developer)

- **Format:** SVG, 16:9, `viewBox="0 0 1920 1080"`. Each slide is written by hand, with no
  scripts, external fonts or images.
- **Theme:** dark.
  - The page is `#1A2E24`, and the panels are a matching dark blue.
  - Outlines are black, and the text is silver gray.
  - Each component has its own accent color, and all accents are muted.
- **No pink.** Component 08 is cyan, and errors are a clear red.
- **Chain links:** a thick dotted line with an arrowhead. It points from the older event to
  the newer event.
- **Abstract cells:** a cell that stands for events in general is a dotted outline. An
  empty solid cell looks like a defect.
- **Arrows:** straight lines with right angles. No curved arrows.
- **Corners:** the panels keep their rounded corners.

## Reviews (Claude Code)

| Round | Model | Main findings                                                                                          | Outcome                                                |
| ----- | ----- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| 1     | fable | 1 wrong count (37 system contracts, not 4) and wrong table names                                       | Fixed                                                  |
| 2     | fable | Too much text on level 2, wrong facts about `owner_log`, and state colors that reused component colors | Fixed. Level 2 has about 110–130 words for each slide. |
| 3     | fable | About 50 misalignments, with measured coordinates                                                      | Fixed, except the left margin of 01                    |
| 4     | opus  | The pink look of the error color, and arrows that did not touch their targets                          | Fixed                                                  |

Before the redesign, a research step looked at how others explain logs, event sourcing and
queues. The slides use these conventions:

- the log as a tape, from Kreps and Kafka,
- the log as the hub of derived views, from Kleppmann,
- consumer groups as lanes, from Confluent,
- projections as a fold, from Greg Young.

## Open items

1. **The developer's observations.** The developer sees more issues in the visual
   understanding of the slides. Record them here, and decide what to change.
2. **Amount of text.** The target was about 100 words for each level-2 slide. The slides
   have 109–129 words. More cuts would remove facts.
3. **Left margin of 01.** The client panels start at x=36, but the other slides use x=80.
   The role name `reader_consumer_queue` needs the space.
4. **Cyan and teal.** The cyan of 08 is close to the teal of 05.
5. **Tinted panels.** Some panels use a tint of the component color, not the plain panel
   blue. Decide whether to keep the tints.
6. **The events of the pacer on 07.** The slide shows 4 examples. The pacer can also append
   `connection closed`, `event released` and `event dead-lettered`.
7. **Rendering on GitHub.** The slides were rendered only with Chrome. Check them on
   GitHub.
