# SOP 0014: Add or change a term in the ubiquitous language

Serves: ADR A01, A13

## Intent

Give each term one meaning, and make each term easy to find with a search.

## Guard rules

The ubiquitous language of this bounded context follows Eric Evans, Domain-Driven Design.
Add a term only if it obeys each rule:

1. **It is a concept of the model.** Do not add an attribute, a state, a rule, a procedure
   or an implementation detail. Those belong in the other documents.
2. **It has a specific meaning here.** Do not add a common word that has its usual
   meaning. If a common word is necessary, put it in context, for example "Consumer
   group", not "Group", and "Assignment deadline", not "Deadline". A common word can get a
   different meaning in a different context, now or later (RFC 0048).
3. **It has one meaning, and the meaning has one term.** Do not add a synonym. The code,
   the documents and the team use the same term for the concept.
4. **The definition says what the concept is.** It stays true if the implementation
   changes. It does not name tables, directories, intervals or limits.
5. **The definition is not circular.** It does not explain the term with a word that means
   the same thing.
6. **A change to a term is a change to the model.** Change the code and the documents that
   use the term in the same commit.
7. **Discuss an unclear term before you add it.** Record the discussion in an RFC.

## Format

Each entry is one line in `docs/canon/ubiquitous-language.md`:

```markdown
- **Consumer:** A client that receives and processes events for a consumer group. Each event goes to only one consumer in the consumer group.
- **Kernel:** The bootstrap of the database, which is the first part of the initial setup. It holds what the system needs to store the lineage events and interpret them as expected. See [ADR B04](adr/B04-structure-from-events.md).
```

- Write the term in the singular, unless the term names a set, for example "Lineage
  events". Use the case that the term has in a sentence.
- Write the definition in one or two sentences. Each sentence has 25 words or fewer.
- Write the definition in STE.
- Do not break the line. A search returns lines, so a broken entry is lost.
- The file holds only entries. Do not add a title, an introduction, a heading or a blank
  line. The rules for the file are in this SOP and in RFC 0043.

## Steps

1. Search the ubiquitous language for the term and its synonyms:
   `grep -i 'consumer' docs/canon/ubiquitous-language.md`
2. If the term exists, change its line. Do not add a second line for the same term.
3. If a different term has the same meaning, use that term. Do not add a synonym.
4. Write the line in the format above.
5. If the term needs a longer explanation, add `See [title](path).` at the end of the
   line. The linked document must define the term in full. Write the path relative to
   the ubiquitous language file.
6. Put the line in alphabetical order. Ignore the case. A shorter term comes before a
   longer term that starts with the same words: "Consumer" comes before "Consumer
   group".
7. Check the order and look for duplicate terms:

   ```sh
   sed -n 's/^- \*\*\([^*]*\):\*\*.*/\1/p' docs/canon/ubiquitous-language.md | LC_ALL=C sort -c -u -f
   ```

   If the command shows no output, the order is correct. If it shows `disorder`, move
   the term that it names.
8. If you changed the meaning of a term, find the documents that use the term:
   `grep -rni 'consumer group' docs`. Update each text that uses the old
   meaning.
9. Commit the ubiquitous language with the change that uses the term.

## Reading

- Find one term: `grep -i '^- \*\*consumer' docs/canon/ubiquitous-language.md`
- Find each line that uses a word: `grep -i 'consumer' docs/canon/ubiquitous-language.md`
- Find a term without its exact spelling: `fzf < docs/canon/ubiquitous-language.md`
