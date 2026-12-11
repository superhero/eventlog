# RFC 0043: Format of the ubiquitous language

2026-11-29 · Developer and Claude Code · Outcome: ADR A13, SOP 0014

The new documentation in `docs-tmp/` has a file, `canon/ubiquitous-language.md`. It
defines the ubiquitous language of this bounded context.

- **Finding:** Agents and people find a term with `grep` or a fuzzy finder. These tools
  return lines, not sections. So a line that holds only the term is not useful.
- **Claude Code proposed:**
  - One heading for each term, with fields for the definition, rules, words to avoid,
    related terms and the source.
  - Or a table, or a Markdown definition list.
- **Developer:**
  - The file is only a list of terms. It has no title and no introduction. The rules for
    the file are in this RFC and in its SOP.
  - The definition is on the same line as its term.
  - If a term needs a longer explanation, its line refers to a document that defines the
    term in full.
  - Add each term in alphabetical order. People also read the file.
  - All documents in `docs-tmp/` use Simplified Technical English (STE).
- **Dropped:** a heading for each term, a table and a definition list. A search result
  from a heading shows the term without its definition. A table row is hard to read and
  to change in plain text.
- **Review of the first list:** Claude Code added 61 terms from the ADRs and SOPs. The
  developer removed most of them:
  - Common words that keep their usual meaning, for example "append", "body" and "confirm".
  - Attributes, for example "connection ID".
  - States, rules and procedures, for example "waiting work", "system subject" and
    "major change". These are documentation, not terms.
  - Circular definitions, for example a contract defined as a schema.
  - Implementation details in a definition, for example a table name or an interval.
  - A common word without context. "Subject" became "Event stream subject".
- **Ubiquitous language:** the developer asked to align the rules with Eric Evans.
  Evans, as quoted by the sources below, says:
  - The model is the backbone of a language that all team members use, in speech, in
    writing, in diagrams and in the code.
  - A change in the language is a change to the model.
  - The language is precise and has no ambiguity. Domain experts object to terms that do
    not fit the domain, and developers look for ambiguity.
  - One language applies within one bounded context. A new context starts where the
    language changes.
  - Sources: [Martin Fowler, Ubiquitous Language](https://martinfowler.com/bliki/UbiquitousLanguage.html),
    [Martin Fowler, Bounded Context](https://martinfowler.com/bliki/BoundedContext.html),
    [Evans, DDD Reference](https://domainlanguage.com/wp-content/uploads/2016/05/DDD_Reference_2015-03.pdf).
- **Decisions on single terms:**
  - **Kernel:** "Structure kernel" and other names were rejected. The term stays "Kernel".
    Its definition says what the kernel is, the bootstrap, not that it is minimal, because
    its size can change.
  - **Lineage events:** the second part of the initial setup, after the kernel setup.
    They build the system in the same way as a user uses it. "Lineage" alone and "Events
    lineage" were rejected.
  - **Event stream:** in the singular, so that it names the one log, not the project or
    the table `event_streams`.
  - **Event contract:** "Contract" alone was general, and a schema is only one way to write
    a contract down. So the definition is the agreed form of the events.
  - **File name:** `vocabulary.md` became `ubiquitous-language.md`. The name tells which
    concept the file holds.
  - **Added after the review:** Projection, Producer and Subscription. The developer
    asked for Projection. Producer is the counterpart of Consumer. Subscription is used in
    the Consumer group entry.
- **Final review:** a review on Fable 5.2 changed four entries. "Topic" was a synonym of
  "subject", and "broadcast" and "subscriber" are not concepts of the model.
- **JIT:** the developer asked to add JIT. JIT is a PostgreSQL feature, not a concept of
  the model, so it failed rules 1, 2 and 4. Claude Code proposed a glossary for the names
  of technologies and tools. The developer dropped it. RFC 0042 explains JIT.
- **Outcome:** ADR A13 and SOP 0014, with the guard rules in SOP 0014. Each entry is one
  line: `- **Term:** Definition.` A command checks the order of the terms.
- **Open:**
  - Done (2026-12-02): `docs-tmp/` merged into `docs/`. ADR A01 names the ubiquitous
    language as part of the canon, and SOP 0014 uses the new paths (RFC 0045).
  - The ADRs, SOPs and code use other words for some terms of the ubiquitous language.
    Examples: "contract" for event contract, "stream" for event stream, and the subject
    `derived behavior` for structure events. Each one needs a rename or a decision (SOP
    0014, rule 6).
  - Dead letter: the work becomes a dead letter when the connection of the consumer
    closes. The entry says "before the consumer stopped".
  - Lineage events: SOP 0011 adds lineage events after the first deployment too, but the
    entry names only the initial setup.
