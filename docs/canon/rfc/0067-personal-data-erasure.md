# RFC 0067: Erasure of personal data

2026-12-21 · Claude Code · Outcome: open, five options and one recommendation; the developer
decides

## Problem

- The log keeps each event. A profile save stores a name, a title and an email in the log. A
  later save with empty texts hides the email, but the earlier events keep it (RFC 0051,
  "Profile history").
- A client can store personal data in each event body of its own aggregates.
- The system has no way to erase personal data. An operator who must follow the GDPR needs
  one.
- The choice decides what an event can store, and what a replay can build again
  ([issue #27](https://github.com/superhero/eventlog/issues/27)).

## Terms of the law

These are terms of the GDPR, not terms of the model. The ubiquitous language does not change
now (SOP 0014, rule 6).

- **Personal data:** "any information relating to an identified or identifiable natural
  person" (Article 4(1)). An identifier such as a name, a number or an online identifier is
  personal data.
- **Data subject:** the person that the personal data is about (Article 4(1)).
- **Controller:** here, the operator of a deployed system. The operator decides if a request
  is valid, and if an exception of Article 17(3) applies. The system must make the erasure
  possible.

## What the law asks

This RFC is a technical comparison. It is not legal advice.

- **Article 17(1):** "the controller shall have the obligation to erase personal data without
  undue delay" when a ground applies, for example a withdrawn consent, or data that is "no
  longer necessary" for its purpose.
- **Article 12(3):** the controller tells the data subject what it did "without undue delay
  and in any event within one month of receipt of the request". Two more months are possible
  for a complex request.
- **Article 19:** the controller tells "each recipient to whom the personal data have been
  disclosed" about the erasure, "unless this proves impossible or involves disproportionate
  effort". A consumer of a different organization is such a recipient. A consumer of the
  operator holds a copy that the operator must erase too.
- **Article 5(1)(e):** personal data is "kept in a form which permits identification of data
  subjects for no longer than is necessary" (storage limitation). This applies with no
  request.
- **Recital 26**, with the definition of pseudonymization in Article 4(5): pseudonymized data
  that "could be attributed to a natural person by the use of additional information" is
  personal data. Data is anonymous only when the data subject "is not or no longer
  identifiable", with "all the means reasonably likely to be used".
- **EDPB Guidelines 02/2025, version 2.0** (blockchains, adopted 2026-07-07). A blockchain is
  not this log, so these are analogies:
  - "technical impossibility cannot be invoked to justify non-compliance with GDPR
    requirements" (paragraph 50).
  - After the deletion of a key, the data is "unintelligible, at least until the algorithm is
    broken". Also: "encrypted personal data is still personal data" (paragraph 51).
  - It is "not advisable" to put clear text, encrypted or hashed personal data on a chain.
    Such data "should be stored off-chain" (paragraph 104).
  - "The rights to erasure and to object must be complied with by design" (paragraph 102).
  - A later transaction that cancels an earlier one can be a rectification. A rectification
    that needs an erasure needs the solutions for a deletion (paragraph 106).
- **EDPB report on the right to erasure** (coordinated enforcement action, adopted
  2026-02-10):
  - Issue 7: some controllers "only apply basic pseudonymisation or partial masking, although
    such a process would not fulfil the requirements of the GDPR regarding deletion".
  - Issue 6: it is not always advisable to change a backup. Then the controller should have
    procedures to "keep track of erasure requests and comply with them on restored systems".
  - A recommendation for controllers: "Verify that erasure has been carried out and be able
    to demonstrate such erasure."
- **The test for each option:** is the data that stays still personal data?

## Now

- **The log is one plain table.** It has no partitions, and no hash or checksum of an event.
  Thus a change of a stored body breaks no chain.
- **No client can change it.** Clients have no privilege on `log`, and act only through the
  entry points (ADR C01). No trigger refuses an UPDATE or a DELETE, so a routine of the log
  owner can change a row. A structure event can create such a routine (ADR B04).
- **Each insert validates the body** against its contract (`contract_validate`), also in a
  replay. A contract never changes (ADR D02).
- **The idempotent check** reads the aggregate, the root and the event name. It does not read
  the body.
- **The replay checks** replay four system aggregates (`qa/replay-structure.js`). They do not
  replay `system login`. A full replay is not built (ADR B02).
- **System aggregates get no routes** (RFC 0044). Thus no consumer gets a profile event.
- **Nothing is deployed.** `sql/` and `lineage/` change in place (ADR A03). Thus no option
  must convert old data.

Personal data is or can be in these places:

| Place                                                   | Data                                                                                    |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `log.event_body`                                        | The profile: `login`, `name`, `title`, `email`. Each body of a client aggregate.        |
| `log.root`, `aggregates.root`                           | The login is the root of `system login`. A client can use an email or a name as a root. |
| `log.pg_session_user`, `connections`, `consumers`       | The login that appended the event (ADR B05).                                            |
| `login_profiles`                                        | The last save of each login.                                                            |
| `schedules.event_body`, the `schedule registered` event | The stored event of a schedule. Each run publishes a new copy.                          |
| A notification                                          | The body, until the consumer reads it.                                                  |
| The stores of the consumers                             | Each copy that a consumer made.                                                         |
| Old row versions, the WAL, backups, read replicas       | Each state of a row before a change.                                                    |
| The server log                                          | No body by default: it has no parameter values (ADR B03).                               |

## Options

"Existing history" means the events that are in the log when an erasure is asked for.

1. **Key deletion (crypto-shredding).** Each data subject has a key. The personal fields of a
   body are encrypted with it. The erasure deletes the key.
2. **A separate store.** A table that is not a projection holds the personal data. An event
   holds only a random reference. The erasure deletes the row of the store.
3. **An erasure event and redaction.** One entry point appends an event that records the
   erasure. The projection of that event clears the projection rows, also in a replay. In the
   same transaction, the bodies of the earlier events are redacted. The redaction is the only
   sanctioned change of a stored event.
4. **No personal data in events.** A rule for each contract, with a check where a check is
   possible. The system has no erasure, because the log has nothing to erase.
5. **Retention.** The log is partitioned by time. A job drops each partition that is older
   than a limit.

The options can go together. Option 4 alone moves the personal data to a place outside the
log, and inside the system that place is option 2. The comparison is for the data of the system
(`system login`) and for the aggregates of the clients.

## Comparison

| Aspect                                | 1 Key deletion                                                                                                                                                                              | 2 Separate store                                                                                                     | 3 Erasure event and redaction                                                                                                                                                                         | 4 No personal data in events                                                                                      | 5 Retention                                                                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing history                      | No row changes. The encrypted fields stay, and no one can read them.                                                                                                                        | No row changes. The reference stays, and finds nothing.                                                              | The bodies change in place. The rows, the IDs and the order stay. One event is added.                                                                                                                 | No row changes. Personal data that is in a body by mistake stays.                                                 | The rows are removed, also the data that is not personal.                                                                                                                                                |
| Erasure of one data subject           | Yes.                                                                                                                                                                                        | Yes.                                                                                                                 | Yes.                                                                                                                                                                                                  | No. A mistake has no remedy.                                                                                      | No. The deletion is by time, and comes only at the end of the retention time.                                                                                                                            |
| Is the body data that stays personal? | Not settled. The ciphertext stays, and "encrypted personal data is still personal data" (EDPB, paragraph 51).                                                                               | The reference stays. It is not personal data only if it is random and nothing else connects it to the data subject.  | With the whole body erased (question 3), nothing of the bodies stays after VACUUM. With only some fields erased, the other fields stay, and the root connects them.                                   | Nothing stays, if each client obeys the rule.                                                                     | Yes, in each partition that is not dropped.                                                                                                                                                              |
| The root and the login (question 4)   | They stay.                                                                                                                                                                                  | They stay.                                                                                                           | They stay.                                                                                                                                                                                            | They stay. The rule must include them.                                                                            | They stay in each partition that is not dropped.                                                                                                                                                         |
| Replay                                | The log replays the same. A projection cannot build the erased values. Its result depends on the keys, which are outside the log (ADR B01).                                                 | The log replays the same. The store is not built from events, so a replay cannot build it (ADR B01).                 | A replay inserts the redacted bodies, and gives the state after the erasure. Each insert validates again, so the row of a redacted body needs a mark that skips the validation (question 6, ADR D02). | No change.                                                                                                        | No replay from the first event after the first drop. Each projection needs a snapshot as a new start. The system events must stay: the version allocation (RFC 0044) and the structure replay read them. |
| Idempotent contracts                  | No change.                                                                                                                                                                                  | No change.                                                                                                           | No change. The rows stay.                                                                                                                                                                             | No change.                                                                                                        | Broken. After the drop, the root does not have the event, so a second append is stored.                                                                                                                  |
| Projections                           | A projection in the database cannot read a field that the SDK encrypted. Encryption in the database needs an extension.                                                                     | The store replaces `login_profiles`. This reverses the choice of 2026-12-07: an event with a projection (RFC 0051).  | The projection of the erasure event clears the rows. `login_profiles` stays a projection. Each projection of a client needs the same rule.                                                            | `login_profiles` cannot stay a projection. The profile needs the store of option 2, or the portal has no profile. | `consumer_queues` has a foreign key to `log`, and `aggregates` has one row for each event. Both must drop the same ranges.                                                                               |
| Consumers (Article 19)                | A consumer that decrypted a body has the clear text. It needs a message about the erasure.                                                                                                  | A consumer reads the store when it needs the values. A consumer that keeps a copy needs a message about the erasure. | If the erasure event is a usual publication (question 5), each subscribed consumer group gets it.                                                                                                     | Not applicable.                                                                                                   | No consumer gets a message about a drop.                                                                                                                                                                 |
| Backups, WAL and old row versions     | The backups of the log need no action, but only if the keys are outside this database. A key table in this database is in the same backup, and then the option gains nothing over option 3. | As option 3, for the store.                                                                                          | The old body stays in an old row version until VACUUM, and in the WAL and in each backup until its retention ends.                                                                                    | No action.                                                                                                        | As option 3, for the dropped partition.                                                                                                                                                                  |
| SDK and clients                       | The largest change: each producer encrypts, each consumer decrypts, and both need a key client.                                                                                             | New routines to save, read and erase personal data. A producer makes two writes. A consumer makes one more read.     | One new routine. Appends and reads do not change. A consumer that keeps personal data handles the erasure event (question 5).                                                                         | No routine. Each client keeps personal data in its own system. The profile routines change or go.                 | No change for clients. One setting for the operator.                                                                                                                                                     |
| Performance (not measured)            | Each append and each read of an encrypted body encrypts or decrypts, and reads a key. Base64 makes a field about one third larger, against the body limit (RFC 0034).                       | One more write for each save of personal data, and one more read for each use. Other appends do not change.          | Appends and reads do not change. An erasure reads the events of a root through `aggregates` (RFC 0055) and updates each row.                                                                          | No change.                                                                                                        | Each append is routed to a partition. For the queue, RFC 0021 measured about 0.45 ms more for each publication. For the log: not measured.                                                               |
| Dependencies and RDS (ADR A02, A08)   | pgcrypto in the database (RDS has 1.4 for PostgreSQL 18; SOP 0008 needs an RFC and an ADR), or `node:crypto` in the SDK. A key service outside the database adds a cost.                    | None.                                                                                                                | None.                                                                                                                                                                                                 | None.                                                                                                             | None. pg_cron runs the drop (ADR A12).                                                                                                                                                                   |
| ADRs that change                      | B01, C04, and a new ADR. With encryption in the SDK also D01 and D03: a contract cannot describe an encrypted field.                                                                        | B01, C04, and a new ADR.                                                                                             | B01, B02, D02, C04, and a new ADR.                                                                                                                                                                    | B01, B02 and D02 stay. A new rule in SOP 0003, or a new ADR.                                                      | B01, B02, and a new ADR. It conflicts with a correction (RFC 0056), which can get a position in a dropped range.                                                                                         |

## What no option solves alone

- **Identifiers outside the body.** In each option, the root and the login stay in `log`,
  `aggregates`, `connections` and `consumers`. The root is in the primary key of `aggregates`
  and in the idempotent check, and the login shows who appended an event (ADR B05). They are
  personal data when they identify the data subject, or when the operator keeps data that
  connects them to the data subject. See question 4.
- **Backups and a restore.** Each option that deletes in this database leaves the old state in
  the backups until their retention ends. On RDS, the retention of the automated backups is 0
  to 35 days, and "manual snapshots aren't subject to the backup retention period". A restore
  to a time before an erasure also removes the erasure. The operator must then do it again.
  See question 7.
- **Old row versions.** "In PostgreSQL, an UPDATE or DELETE of a row does not immediately
  remove the old version of the row." VACUUM removes it.
- **Copies at consumers.** A consumer that stored personal data must get a message about the
  erasure (Article 19). No option gives it without a design for that message. See question 5.
- **Storage limitation.** Only option 5 deletes data with no request, and option 5 does not
  answer a request.

## Recommendation (Claude Code)

**Option 3: an erasure event and redaction.** One entry point, with its own permission role,
appends an event that records the erasure. The projection of that event clears the projection
rows. In the same transaction, the bodies of the earlier events of the root are made empty.
The rule of option 4 applies to the identifiers: a root and a login are not a name or an
email.

Reasons:

1. **The bodies are really deleted.** This log is a plain table, so a deletion is possible, and
   the EDPB accepts no technical impossibility. The root and the login stay, as in each
   option. Question 4 gives the rule for them.
2. **It works for each event.** It also removes personal data that is in a body by mistake.
   Options 2 and 4 have no remedy for that, so they would need option 3 as an emergency
   procedure.
3. **The order rules hold.** The rows, the IDs, the order, the idempotent check and the queue
   do not change. Thus the order rules of ADR B02 and of `qa/replay-order.js` hold.
4. **The hot path does not change.** No dependency, no new store, no cost, and no change for
   RDS.
5. **The erasure is an event.** Thus a replay gives the state after the erasure, and consumers
   can get the event in the usual flow (question 5). A correction of issue #28 uses the same
   flow (RFC 0056).
6. **The profile stays an event with a projection**, as the developer chose (RFC 0051).

Costs:

- ADR B01 gets one exception: the redaction changes stored bodies. RFC 0056 lists the same
  rule, "clients only append events", as a conflict of a correction.
- A replay cannot build the erased values again. That is the purpose of an erasure. With the
  whole body erased, the values that are not personal are also lost (question 3).
- A login with the erasure role can remove data. The erasure event records who did it, and for
  which events (ADR B05). The role is a capability of its own (ADR C04).
- Each projection must obey a rule: a redacted event adds nothing, and the erasure event
  removes what the erased events added. Otherwise the live path and a replay give different
  results.

Why not the other options:

- **Option 1:** its legal state is not settled, and it is the largest change. It helps only
  with keys outside the database, which is a new system with a cost.
- **Option 2:** it is the design that the EDPB recommends for a blockchain, which cannot
  delete. This log can. It adds state that is not built from events, and it reverses the
  profile choice.
- **Option 4 alone:** the system cannot enforce it, and a mistake has no remedy.
- **Option 5:** it is storage limitation, not erasure on request. It also ends the replay from
  the first event.

## Questions for the developer

Each recommendation is the recommendation of Claude Code, not an answer of the developer.

| #   | Question                         | Options                                                                                                                                                                                                                                                    | Recommendation                                                                                                                                                                                                                |
| --- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Which option                     | 1 to 5, alone or together.                                                                                                                                                                                                                                 | 3, with the rule of option 4 for the root and the login (question 4).                                                                                                                                                         |
| 2   | Unit of an erasure               | (a) All events of one root of one aggregate. (b) As (a), and also single events by ID. In both: only aggregates that are not system aggregates, and `system login` through its own entry point.                                                            | (b). `aggregates` finds the events of a root (RFC 0055). The IDs are for personal data on a different root. The limit keeps the structure replay and the queue, as question 2 of RFC 0056 does.                               |
| 3   | What an erasure removes          | (a) The whole body. (b) Only the fields that the contract marks as personal.                                                                                                                                                                               | (a). While the root connects the events, each field is about the data subject, and a removal of some fields is the "partial masking" of the EDPB report. (b) can come later, for an event that is about more than one person. |
| 4   | The root and the login           | (a) A rule: they are opaque IDs, never a name or an email. An erasure does not change them. The operator deletes what connects them to the person. (b) An erasure also replaces them.                                                                      | (a). The root is in a primary key and in the idempotent check. The login is on each event (ADR B05).                                                                                                                          |
| 5   | The erasure event                | (a) An event of the same aggregate and root, with a reserved event name and a contract that the system registers. It is a usual publication. (b) An event of a new system aggregate. No consumer gets it (RFC 0044), and the operator tells the consumers. | (a). The consumers that got the events also get the erasure (Article 19), and the timeline of the root shows it. For `system login`, no consumer exists.                                                                      |
| 6   | A redacted body and its contract | (a) The erasure sets a mark on the row, and a marked row skips the validation. (b) No mark: the redacted body must match its contract.                                                                                                                     | (a). An empty body does not match a contract with required fields. A replay inserts the redacted event before the erasure event, so only a mark on the row can tell. It is a kernel change.                                   |
| 7   | Backups and a restore            | (a) A duty of the operator, in the handbook: a limit for the backup retention, and a list of the erasures outside the database, to do them again after a restore. (b) The system exports the erasures.                                                     | (a). The backups belong to the operator, not to the system.                                                                                                                                                                   |

## Open design items of option 3

These need no decision now. The build plan answers them.

- **Who redacts.** The entry point, or the trigger of the erasure event. With the trigger, the
  append of the erasure event is the whole erasure, and a replay repeats it with no effect.
- **The contract of the erasure event.** `log` has a foreign key to `contract`, so each
  aggregate needs the contract before its first erasure.
- **Routes.** A consumer group that selects only some events of an aggregate must get the
  erasure event too.
- **Schedules.** A `schedule registered` event holds a copy of the body, and it is an event of
  a system aggregate. It conflicts with the limit of question 2. Each run of the schedule
  publishes a new copy.
- **Projections and a marked row.** `on_login_profile_saved` writes `name`, `title` and
  `email` into NOT NULL columns. A replay of a redacted save must not fail there.
- **Appends after the erasure.** Can the root get new events?
- **Work that waits.** `event_read` gives the redacted body. A notification that was sent has
  the old body.
- **VACUUM.** It cannot run in the transaction of the entry point. It is a step of a job or of
  the operator. It makes the space available for new rows, and does not overwrite it.
- **A dropped login.** Its profile row stays (RFC 0051). Who can erase it?
- **The server log.** It has no parameter values by default (ADR B03). An operator who logs
  them gets bodies in the server log and in CloudWatch Logs.
- **Marks for personal fields**, if question 3 gets (b) later. Ajv refuses a keyword that it
  does not know, in its default strict mode, so the compiler must learn the keyword.
- **The tests.** pgTAP proves that the bodies are empty, that no ID changed, and that the
  projection is clear. A probe proves that a consumer gets the erasure event (SOP 0021). A
  replay check replays a log with an erased profile.
- **The event ID.** An erasure changes no ID, so it does not depend on the build of the
  `NUMERIC` key (RFC 0056). A correction adds an event and removes nothing, so it is not an
  erasure.

## Documents that change with the build

Not now (SOP 0014, rule 6): ADR B01, B02, C04 and D02, a new ADR for the erasure, the
ubiquitous language, SOP 0003 and SOP 0009 (the rule for a root and a login), chapters 3 and 4
of the handbook, and a guide for the operator.

## Sources

- [GDPR, Regulation (EU) 2016/679](https://eur-lex.europa.eu/eli/reg/2016/679/oj): Articles
  4, 5, 12, 17 and 19, and recital 26.
- [EDPB Guidelines 02/2025, version 2.0](https://www.edpb.europa.eu/system/files/2026-07/edpb_guidelines_202502_blockchain_v2_en.pdf),
  on the processing of personal data through blockchain technologies, adopted 2026-07-07.
- [EDPB report on the right to erasure](https://www.edpb.europa.eu/system/files/documents/2026-02/edpb_cef-report_2025_right-to-erasure_en.pdf),
  the 2025 coordinated enforcement action, adopted 2026-02-10.
- [PostgreSQL 18, "Recovering Disk Space"](https://www.postgresql.org/docs/18/routine-vacuuming.html),
  section 24.1.2.
- [Amazon RDS, backup retention period](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.BackupRetention.html).
- [Amazon RDS, creating a DB snapshot](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_CreateSnapshot.html).
- [Amazon RDS for PostgreSQL, extension versions](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html).
- Not read at the source:
  - The ICO guidance on the right to erasure. Its server refused the request (HTTP 403). It is
    UK guidance. This RFC does not use it.
  - The judgment C-413/23 P, EDPS v SRB (2025-09-04), on pseudonymized data. The EDPB report
    names it, and says that the EDPB prepares guidelines on anonymization after it. Thus the
    legal state of option 1 can change.
