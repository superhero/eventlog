# ADR A13: One ubiquitous language defines the terms of the bounded context

Status: Accepted · 2026-11-29

## Context

The documents, the code and the team use terms such as "consumer" and "contract".
Without one definition, a term can get different meanings in different texts, and
different terms can get the same meaning.

## Decision

- One file, `canon/ubiquitous-language.md`, defines the ubiquitous language of this
  bounded context.
- Each term has one meaning. Each meaning has one term.
- The file holds only the terms and their definitions. It is easy to search and easy to
  read.
- A term that needs a longer explanation refers to the document that defines it in full.
- All other documents and the code use the terms as the ubiquitous language defines them.

## Consequences

- A new term, or a changed meaning, is added to the ubiquitous language first.
- A changed meaning makes the texts that use the old meaning incorrect. They must change
  with it.
- RFC 0043 holds the discussion of the format. SOP 0014 gives the procedure.
