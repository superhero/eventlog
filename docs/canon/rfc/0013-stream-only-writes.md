# RFC 0013: The stream as the only write target

2026-11-10 · Developer and Claude Code · Outcome: ADR B01

- **Developer:** clients write only to the stream; everything else is a projection made by
  triggers. The write procedure handles retries and lock waits.
- **Questions and answers:**
  - Failures? They stay a direct write, since a failed write never became an event.
  - Consumer registration? It becomes an event.
  - Schemas? Events in `event_streams`, in a dedicated schema stream, projected into
    `event_schemas`. Initialization bootstraps the first schema for schema events.
- **Reviewer:** with one schema stream, the stream lock serializes version allocation, so
  the separate schema lock and its shared lock space (with queue assignment) go away.
- **Outcome:** ADR B01. ~~Not aligned yet.~~
- **Done (RFC 0019),** 2026-11-29: clients write only to the stream, and triggers project
  the other tables, the schemas and consumer registration too.
