# SOP 0015: Review a handbook chapter

Serves: ADR A01

## Intent

Make each chapter of the handbook correct, short and clear to a reader who has only the
handbook. The handbook will be shared as a PDF, without the other documents.

## Checks

Do each check on each sentence of the chapter. The checks come from the review of chapter
1 (RFC 0045).

### Facts

1. **Each statement is true in the code.** Check it against `sql/` and `lineage/`, not
   only against the ADRs and RFCs. Those can be out of date.
2. **A requirement states the real minimum.** Do not state the version or value that the
   tests pin. Example: "PostgreSQL 18, tested on 18.6", not "PostgreSQL 18.6".
3. **The numbers agree.** If the text gives a count or a limit, the items that it names
   add up to it. Example: a limit of 4 pg_cron jobs needs 4 named reasons.
4. **A purpose is exact.** Say what the component does in this system, not what the
   component can do in general. Example: pg_cron "runs jobs on a schedule", not "runs
   jobs after a commit".
5. **A list is complete, or says what it covers.** Example: "these four extensions", not
   "no other extension" after a list of three.

### Scope

6. **No references** to ADRs, RFCs, SOPs or files of the repository. Repeat the fact. A
   reference to another chapter of the handbook is permitted. It gives the number and the
   title of the chapter: (see chapter 2, "Setup").
7. **Nothing local to the repository:** tests, QA, benchmarks, the Makefile, the
   Dockerfile, the local image or build steps.
8. **Describe what the system supports.** Do not give rules to the developers of the
   system. Example: "The system does not support a custom engine build", not "Do not use
   a custom engine build".
9. **State an intent, not a dependency.** Example: "built to be compatible with Amazon
   RDS. RDS is not a dependency."
10. **Each topic is in the correct chapter.** Move a rule to the chapter that explains
    its reason.

### Words

11. **Each term has its context.** Example: "pg_cron job", not "job". "Instance", not
    "cluster".
12. **Each word has one meaning in the chapter.** Example: do not use "schedule" for a
    pg_cron job, a consumer schedule and an index build.
13. **Two steps get two words.** Example: an extension is "installed" on the instance,
    then "enabled" in the database.
14. **Explain each term that a reader can not know,** in a few words, at its first use.
    Or do not use it. Examples: JIT, trusted extension, `t` in psql, `PUBLIC`.
15. **Use the terms of the ubiquitous language** for the concepts of the model.

### Form

16. **Lists and nested lists, no tables.**
17. **An item with attributes has one sub-item for each attribute.** Example: "Version:"
    and "Preload:" as two sub-items.
18. **Sibling items use the same pattern.** Example: each role starts with a verb.
19. **A risk of data loss or of a failed setup is a GitHub alert** (`> [!WARNING]`),
    before the step that it applies to.
20. **A check has its expected result directly below it.** Use words, not codes: "true",
    not `t`. The result does not mix two numbers for one thing.

### Length

21. **A reason is one or two short sentences.** No figures and no secondary reasons.
22. **No example that the reader does not need.**
23. **One idea in each item.** If an item explains two things, split it or cut one.
24. **Simplified Technical English** (skill `simplified-technical-english`).

## Steps

1. Read the chapter, and the chapters before it.
2. Do the checks 1 to 24. Record each finding with its section, the problem and the new
   text.
3. Verify each fact finding in the code before you change the text.
4. Change the chapter.
5. Record new decisions about the handbook in RFC 0045.
