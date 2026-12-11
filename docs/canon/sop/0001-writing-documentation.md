# SOP 0001: Writing an ADR, SOP or RFC

Serves: ADR A01

## Intent

Keep decisions, procedures and discussions findable, short and current, so the reason
behind a choice and the way to do a task never depend on memory.

## Steps

1. **Pick the type.**
   - A decision and why: ADR. State its goal and meaning only; no routine, table or tool
     names unless they are the decision itself.
   - A procedure for a recurring task on the project's artifacts: SOP. Numbered steps that
     say what to do and in which order; the code describes how it is implemented.
   - A review, proposal or discussion: RFC. Record each item's finding, the positions and
     the outcome, including answers given in conversation.
2. **Pick the ID.** ADR: a topic letter plus the next two-digit number in that topic
   (A foundations, B event model, C access and write path, D contracts, E delivery,
   F code; a new topic takes the next free letter). SOP and RFC: the next `NNNN`. Never
   reuse or renumber an ID.
3. **Create the file** as `docs/canon/<type>/<id>-short-title.md` and add it to that folder's
   `README.md`.
4. **Write it.**
   - ADR: `# ADR <id>: <decision>`, a status line with date, then Context, Decision and
     Consequences.
   - SOP: `# SOP NNNN: <task>`, a `Serves:` line naming its ADRs, then numbered steps.
     Add sections such as Intent, Reference or Troubleshooting where they help; there is
     no fixed structure.
   - RFC: `# RFC NNNN: <topic>`, a line with date, participants and outcome, then the items.
5. **Keep it short, but complete for the task.** Lists over prose.
   - Someone following an SOP must be able to do the whole task from it, without looking
     anything up, unless the lookup is itself a step (for example, checking a list).
   - Include the commands, short examples, values, rules and traps the task needs.
   - When a value is defined elsewhere, such as limits in a specification, include it and
     name the defining file. Change both together.
   - ADRs and RFCs do not restate the code.
6. **Link it.** An RFC names the ADRs its outcome produced or changed; an ADR names the RFC
   holding its open questions; an SOP names the ADRs it serves.
7. **Change it in place.** Edit the document and update its status and date; git keeps the
   history. A decision replaced outright gets a new ADR, and the old one's status becomes
   `Superseded by ADR <id>`.
8. **Keep machine-local notes out.** They go in the git-ignored `.agents/`.
   **Keep open work out of the canon.** Each open item is a file in `docs/backlog/`.
9. **Commit it with the change** it documents.
