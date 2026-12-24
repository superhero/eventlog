# RFC 0045: Structure of the documentation

2026-11-29 · Developer and Claude Code · Outcome: merged into `docs/` on 2026-12-02, ADR A01,
SOP 0015; open: a guide for schedules, the SDK in the handbook

The new documentation was written in `docs-tmp/`, and then merged into `docs/`. The readers are the
developers who use or change the system.

- **Structure:**
  - `canon/`: the ADRs, RFCs and SOPs, and the ubiquitous language (ADR A13).
  - `manual/handbook/`: a walkthrough of the system from A to Z.
  - `manual/guide/`: one guide for each use case.
  - `overview/`: an overview of the system.
- **Handbook:**
  - The first name of the directory was `manual/ledger/`.
  - The developer proposed to rename the lineage to "ledger". Then the developer proposed
    "ledger" in place of "log" in RFC 0044.
  - Claude Code noted that "ledger" and "log" have the same common meaning: the full record
    of all entries. Rule 3 of SOP 0014 requires one term for each meaning.
  - The developer kept "log" and renamed the directory to `manual/handbook/`.
  - The developer added `manual/kernel/` for the kernel setup, and then removed it.
- **Chapters of the handbook:**
  - The chapters follow the order in which the system is built. Each chapter uses only
    what the chapters before it explain.
  - The chapters are: Prerequisites, Setup, Write events, Read from projections, Consume
    events, and Scheduled events. The last title was "Publish events for later" for a
    short time, after RFC 0048 gave "schedule" its contexts. The developer chose
    "Scheduled events" again, because a chapter title is not a model term.
  - A reference to another chapter gives its number and its title, for example
    (see chapter 6, "Scheduled events"). The developer asked for this (SOP 0015, check 6).
  - The chapters after Setup follow what a user does with the system: write, read,
    consume and schedule. Consumer groups, subscriptions and pace are part of Consume
    events. The pacer is part of Scheduled events, because it is a pg_cron job that does
    the tasks of that chapter. Consume events only refers to it. The developer asked for
    this.
  - Setup has two parts: the kernel and the lineage. Its subchapters explain what each
    component does. The kernel subchapters follow the order of the files in `sql/`.
  - Claude Code first proposed 19 chapters. The developer reduced them: one chapter for
    the prerequisites, and one chapter for the kernel and the structure events.
  - Each chapter lists the system events that it adds. There is no chapter for the system
    events, and no chapter for the locks.
  - The handbook uses lists and nested lists, not tables.
  - SOP 0015 lists the checks for a review of a chapter. The checks come from the
    corrections that the developer made to chapter 1.
  - The handbook does not refer to ADRs, RFCs, SOPs or files of the repository. If a
    chapter needs a fact from those documents, the chapter repeats the fact. The handbook
    will be shared as a PDF, and the PDF does not include those documents.
  - The handbook describes what the system supports. It does not give rules to the
    developers who change the system. The ADRs and SOPs give those rules.
  - The handbook does not cover what is local to the repository, for example the
    benchmarks, the tests and the Makefile.
  - The outlines of chapters 3 to 6 were reviewed against the code before the full text
    was written (SOP 0015). The review changed the order of the sections of chapters 3
    and 5, and added the warnings as alert blocks with their text. Chapter 2 got the
    entry point of the index build request and a "System events" section.
  - The full text of chapter 3 (2026-12-02, Claude Code) has no SDK section and no SDK
    items. "Register a contract" has five subsections: the registration, the version,
    the schema, the names and the removal. "Event order" also gives the order of
    `system consumer coordination` and `system connection`, because their appends do not
    lock the aggregate. Each SQL example is a code block.
  - A review of chapter 3 with SOP 0015 followed. The chapter uses "append entry point", as chapter
    2 does, not "write entry point". The order of the event IDs depends on the server clock,
    and the chapter says so.
  - The full text of chapter 4 (2026-12-03, Claude Code) has no SDK items. It uses
    "list" only as a noun, for the five lists, and "returns" as the verb. Each list gives
    its state in a few words, and chapter 5 keeps the definitions. "Check the reads"
    builds on the check of chapter 3. A replay gives the same projections for "the same
    events in the same order", not "in event ID order", because chapter 3 says that event
    ID order is not commit order.
  - The full text of chapter 6 (2026-12-03, Claude Code) has no SDK items. It owns the
    pacer: the job runs, the pacer round, the pacer step and the failures. It refers to
    chapter 5 for its topics, and does not use "window". Its check registers its own
    subscription, so it does not depend on the check of chapter 5. It repeats the warning
    of chapter 3 for an event publication with no subscription, because check 19 of SOP
    0015 asks for an alert for each risk.
  - The full text of chapter 5 (2026-12-03, Claude Code) has no SDK items. It defines the
    states of a queued event, assignment pass, free consumer, release and consumer group
    pace. It names the pacer in "Closed connections" and "The limit", and explains it at
    the first use. It uses "time range", not "window", as chapter 2 now
    does too. "Event assignment" claims the event ID order only within one assignment
    pass, because the code gives no stronger order. It states that a quiet consumer group
    keeps the queued events of a closed connection until its next assignment pass, and
    that `order *` normalizes to the prefix pattern `order*`. Its check runs the full cycle
    of a consumer for the consumer group `shipping`.
  - A review of the six chapters together (2026-12-03, Claude Code) made the terms,
    references and checks agree. Chapter 3 gives the retry rules for each entry point whose
    name ends in `_with_retry`. Each "System events" section gives its count. The check of
    chapter 4 needs "no client registered a consumer", because the index builder is a
    consumer of the system. The check of chapter 6 states its effect on the consumer group
    `shipping` of the check of chapter 5. "Client login" stays in the checks: it names a
    login outside the system that has a permission role.
  - The warning about the consumer group `index builder` was removed (2026-12-03). The
    developer will discuss later if a client can use that consumer group. Until then the
    handbook only says that the index builder is its consumer. Later, RFC 0057 review R2
    reserved the group for the system (RFC 0031, "Security fix").
  - Chapter 5 says that a `consumer group unpaced` event starts an assignment pass
    (commit `d833b6f`, 2026-12-03). The developer chose this over a wait for the next
    activity in the consumer group.
  - The checks of chapters 1 to 6 ran on a new QA database (2026-12-03, Claude Code), in
    chapter order, after the setup as the stand-in `qa_main`. Each check passed, except
    the check of `log_administrator.connection_starts` in chapter 2. A client login
    cannot use the schema `log_administrator`, so the function name as text failed. The
    check now finds the function in `pg_proc`.
- **Guides:**
  - A use case is a situation that a person is in. A function of the system is not a use
    case. The handbook explains the functions.
  - The first guides are `create-a-saga`, `rebuild-a-projection` and `trace-an-incident`.
- **Create a saga:**
  - Claude Code first proposed `add-a-service-to-the-system`. The developer proposed
    "react to the events of another service", and then "process pipeline". "Pipeline" was
    dropped, because the terms of the future model are not decided.
  - The developer selected "saga" in the meaning of Greg Young. A saga is stateless and
    sets out the full path from the start. A process manager is stateful and can change
    the path while it runs.
  - A compensation is a semantic undo of a step, not a rollback (Garcia-Molina and Salem).
  - One guide has two sections: "A saga in one direction" and "Add compensation". A second
    guide for compensation was dropped. The headings do not say "Part 1" or "Part 2".
- **Create a saga, full text (2026-12-04, Claude Code):** the developer asked for the
  guide to use the TypeScript SDK. Thus this guide has SDK code, but the handbook does not.
  - A step confirms alone, then publishes its event and finalizes the queued event in one
    transaction. Thus a dead letter has no event of the step. "Saga transaction" below
    replaced this design on 2026-12-24.
  - The helper `startStep` runs the notifications one after another on the consumer's
    connection. Two async handlers on one node-postgres client can otherwise share a
    transaction.
  - A failure is an outcome with its own event. Only an error stops the service, and the
    queued event becomes a dead letter.
  - The code of the guide passed the strict type check against `src/sdk/` on 2026-12-04.
    It did not run against a database.
- **Prevent a second side effect (2026-12-19, Claude Code):** the guide for option E1 of
  RFC 0057. The name is the situation, and chapter 5 uses the words "Second side effect". The
  alternative `reconcile-an-unknown-outcome` names only one part. It is not the dropped
  `continue-the-work-after-a-consumer-stops`: the system cannot know if a side effect
  occurred, so the user must act. The records go on a pool, with no transaction on the
  consumer's connection. The code passed the strict type check against `src/sdk/`. It did
  not run against a database.
- **Rebuild a projection:** the first name was `rebuild-a-database-from-the-event-stream`.
  "Rebuild a projection state" was dropped, because a projection is already a state.
- **Trace an incident:** it replaces `find-why-a-write-failed`,
  `find-work-that-does-not-complete`, `investigate-an-incident` and `trace-what-happened`.
  These cover one situation.
- **Dropped use cases:**
  - `share-the-work-in-a-consumer-group` and `subscribe-to-events-with-a-pattern`: the saga
    guide covers them.
  - `deliver-events-to-other-services`, `agree-on-an-event-contract` and
    `change-an-event-contract`: these are functions of the system. The handbook covers them.
  - `continue-the-work-after-a-consumer-stops`: the system does this without user action.
  - `scale-a-service`: horizontal scaling occurs in the container platform. The saga guide
    can say that the instances share the work in a consumer group.
  - `limit-the-access`: not a use case of the developer. SOP 0009 covers the login roles.
- **Sources:**
  - Greg Young, DDD/CQRS group, 13 August 2016: "One is stateless the other stateful."
  - Hector Garcia-Molina and Kenneth Salem, Sagas, SIGMOD 1987.
  - Gregor Hohpe and Bobby Woolf, Enterprise Integration Patterns, Process Manager.
- **Merge (2026-12-02):** `docs-tmp/` merged into `docs/`.
  - `docs/adr`, `docs/rfc` and `docs/sop` moved to `docs/canon/`. The documents of
    `docs-tmp/canon/` joined them, with the ubiquitous language.
  - `docs-tmp/manual/` and `docs-tmp/overview/` became `docs/manual/` and
    `docs/overview/`.
  - ADR A01, SOP 0001, AGENTS.md and the indexes use the new paths. ADR A01 names the
    canon, the manual and the overview.
- **Saga transaction (2026-12-19):** the saga guide opens a transaction on the consumer
  client and sends `BEGIN`, `COMMIT` and `ROLLBACK` on it (`inTransaction`, `startStep`).
  SOP 0010, step 5, and `src/sdk/README.md` forbid both. The design above needs it: a step
  publishes its event and finalizes in one transaction, so a dead letter has no event of the
  step. The guide sends each statement through one queue, so a review found no fault. The
  options:
  - **Option 1 (recommended):** remove the transaction, and make the contracts of the step
    events idempotent. A second run of a step then publishes nothing. The guide then agrees
    with SOP 0010 and with "Prevent a second side effect", and uses a feature that exists.
    It changes the design of this RFC.
  - **Option 2:** change SOP 0010 and the SDK README to permit a transaction on the consumer
    client when one queue sends each statement of the consumer.
  - **Decision (Claude Code, 2026-12-24): option 1.** The developer delegated the questions
    that need no input of the developer, did not review this decision, and can change it.
    Option 1 uses a feature that exists, and keeps the rule of SOP 0010.
  - **Done (2026-12-24, Claude Code):** each contract of the saga is idempotent. A step
    publishes on a pool, then finalizes on the consumer's connection, and each call commits
    alone. The guide has a table with the result of a stop at each point of a step. The
    guide agrees with SOP 0010, the SDK README and "Prevent a second side effect".
    - **What changed for the reader:** a dead letter can now have the event of its step, when
      the service stops between the publication and the finalization. The saga goes on, and
      the order is also in the dead-letter list. Thus the guide runs the step again, and
      warns against a failure event by hand.
    - **What the design needs:** the external service gives the first answer again for the same
      key. The idempotent contract stops a second `charged`, but not a `refused` after a
      `charged`, because these are two events.
    - **Recovery mode:** the example keeps the default `ACK_RECOVERY`. The guide says that
      `DLQ_RECOVERY` is also safe, because each step takes a key.
    - **Test:** the code blocks of the guide passed the strict type check, and ran as
      processes on a disposable database, one time for each recovery mode. SIGKILL stopped the
      step `payment` at 5 points: before the confirmation, before the charge, before the
      publication, before the finalization and after it. Each point ran on the path to
      `shipping` and on the path with the refund: 20 runs. In each run, each event of the
      saga was in the log one time, and each side effect occurred one time. The test used
      stubs for the external services and is not in the repository. The path with `refused` did
      not run.
- **Open:**
  - Write the handbook, the guides and the overview.
  - Decide if pacing and schedules (RFC 0035) need a guide.
  - Decide how the handbook covers the TypeScript SDK. The developer covers it later,
    because how the SDK is delivered is not decided. Until then, the SDK items stay in the
    outlines, and the full text of a chapter leaves them out.
