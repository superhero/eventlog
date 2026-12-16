# RFC 0048: Terms in context for consumer work and time

2026-12-02 · Developer and Claude Code · Outcome: accepted, entries added 2026-12-02; open: code
names, database term · Reviewed 2026-12-02

The handbook uses generic words as concepts of the model: work, publication, due work,
deadline, expiry, pace, schedule and event database. None of them is in the ubiquitous
language. The review found more such words: queue, assignment, run, interval, step and
pacer.

- **Developer:**
  - A generic word such as "deadline" or "expiry" is not a term of the model without its
    context. The same word can get a different meaning in a different context, now or
    later in this project.
  - Each generic word gets a context that makes it specific. The model does not take a
    common word for one meaning only.
- **Claude Code proposed:** one term in context for each word. The table gives what the
  code does today. SOP 0014 rule 1 decides if the term is an entry of the ubiquitous
  language: an attribute or a state is not an entry, but the documents still use its
  term in context. The review corrected the table and added rows (see "Review").

  | Word today           | What it is in the code                                                                                                                     | Proposed term                   | Kind                                                |
  | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- | --------------------------------------------------- |
  | Work                 | One row of `consumer_queues`: one event in one consumer group, with its progress in that group                                             | **Queued event**                | Concept, entry                                      |
  | Queue                | The queued events of one consumer group, in event ID order                                                                                 | **Consumer group queue**        | Concept, entry                                      |
  | Publication          | An append that also makes one queued event for each consumer group whose subscriptions select the event                                    | **Event publication**           | Concept, entry                                      |
  | Assignment           | The decision that gives one queued event to one consumer. `event queued` or `event assigned` records it                                    | **Event assignment**            | Concept, entry                                      |
  | Due time of work     | `consumer_due_queued_event`: the earliest time that the system can assign the queued event                                                 | **Assignment due time**         | Attribute of a queued event                         |
  | Deadline             | `consumer_deadline_queued_event`: the time at which the queued event expires, if it is unassigned then                                     | **Assignment deadline**         | Attribute of a queued event                         |
  | Expiry               | `consumer_expired_queued_event`: an unassigned queued event whose assignment deadline passed. `event expired` records it                   | **Expired queued event**        | State of a queued event                             |
  | Pace                 | `consumer_group_paces`: at most N event assignments in one consumer group in any window of S seconds                                       | **Consumer group pace**         | Concept, entry. Or an attribute of a consumer group |
  | Schedule             | `schedules`: a named row that publishes one stored event at each run due time                                                              | **Publication schedule**        | Concept, entry                                      |
  | Run                  | One event publication that a publication schedule makes. `schedule run` records it                                                         | **Schedule run**                | Open: a concept, or only a system event             |
  | Next due time        | `schedule_next_due_at`: the earliest time of the next schedule run. It is also the assignment due time of the event that the run publishes | **Run due time**                | Attribute of a schedule run                         |
  | Interval             | `schedule_interval_seconds`: the time from one run due time to the next                                                                    | **Schedule run interval**       | Attribute of a publication schedule                 |
  | Pacer                | The pg_cron job `pacer`, which runs `consumer_queues_pace`                                                                                 | **Pacer**                       | Open: a part of the system, as the kernel is        |
  | Step, round          | One pass of the pacer for one consumer group, and one turn of the pacer loop                                                               | **Pacer step**, **pacer round** | Not entries: implementation                         |
  | Schedule of a job    | `cron.schedule`: the times at which pg_cron starts a job                                                                                   | **Job schedule**                | Not an entry: implementation                        |
  | Schedule of an index | `concurrent index scheduled`: a request for one concurrent index build                                                                     | **Index build request**         | Not decided in this RFC                             |
  | Event database       | The PostgreSQL database that holds the log and the system                                                                                  | **Log database**                | Not an entry: a part of the deployment              |

- **Claude Code noted:**
  - "Queued event" matches the code. The columns of `consumer_queues` already end in
    `_queued_event`. The system event `event queued` records that a queued event exists.
  - "Due time" has two meanings in the code today. A queued event has an assignment due
    time. A publication schedule has `schedule_next_due_at`, the due time of its next
    run. Proposed term for the second: **run due time**. The first proposal, "next
    publication time", was wrong (see "Review").
  - The schedule also has `schedule_deadline_seconds`. It is a number of seconds, not a
    deadline. The assignment deadline of each schedule run is its run due time plus this
    number.
  - "Dead letter" is an entry already. Its definition says "work". With "queued event", it
    becomes: "A queued event that a consumer confirmed, but did not finalize before the
    connection of the consumer closed."
  - The entries Consumer, Consumer group and Subscription are also affected (see
    "Review").
- **Review (Fable 5.2):** a check of each row and each note against `sql/`, `lineage/`,
  `src/sdk/` and the handbook. Each reference is `file:line`. A lineage file has only its
  number, and a handbook chapter has only its number, for example `handbook/05:114`.
  - **Corrections:**
    - "Next publication time" became "run due time".
      - `schedule_next_due_at` is the earliest time of the run, not the time of the
        publication (`lineage/0140:31`).
      - The run gives the same value to the publication as its assignment due time
        (`lineage/0140:35`).
      - The next value is this value plus the interval. It does not depend on the time
        of the run (`lineage/0138:16`).
      - After downtime, each missed run still runs, much later than this time
        (`lineage/0132:6`).
    - "The term assignment deadline covers `schedule_deadline_seconds`" was wrong. The
      column is a duration (`lineage/0132:21`, `lineage/0140:35`).
    - The deadline row said "the last time that a queued event can be assigned". The
      deadline is exclusive. At the deadline, the queued event expires
      (`lineage/0118:31`). An assignment needs a deadline after the clock
      (`lineage/0057:183`).
    - The expiry row said "reached its assignment deadline with no consumer". The state
      starts when a pacer step appends `event expired`, not at the deadline
      (`lineage/0118:22`).
    - The pace row now says "event assignments in one consumer group".
    - "The entries Consumer group and Subscription do not change" was wrong (see
      "Entries that the terms affect").
    - New rows: queue, assignment, run, interval, pacer, step and round, job schedule,
      index build request.
  - **Queued event:**
    - The row is correct. The key of `consumer_queues` is the consumer group and the
      event (`lineage/0026:24`).
    - The columns give seven states (`lineage/0026:9`): unassigned, unconfirmed, ongoing,
      finalized, dead letter, handled dead letter and expired.
    - "Released" is not a state. `event released` removes the consumer, and the queued
      event is unassigned again (`lineage/0045:13`).
    - The assignment due time and the assignment deadline are attributes, not states.
    - One `event queued` makes one queued event for each consumer group
      (`lineage/0028:23`). Thus "three queued events" can be one event in three consumer
      groups. The definition must say this.
    - A queued event does not always come from an event publication. An index build
      request is queued for the consumer group `index builder`, with no subscription
      (`lineage/0099:28`).
    - Risk: "queued event" reads as a state of the entry Event. An event is a record in
      the log. A queued event is not.
    - Words with the same meaning today: "work" and "row". The SDK types are
      `OngoingWork`, `UnconfirmedWork`, `UnassignedWork` and `ExpiredWork`
      (`src/sdk/routines.ts:52`).
  - **Dead letter:**
    - Only one place appends `event dead-lettered`: the check for closed connections
      (`lineage/0073:83`).
    - The condition: the queued event is confirmed, not finalized and not a dead letter,
      and the connection of its consumer is recorded as closed (`lineage/0073:89`).
    - There is no other case. A consumer that unregisters keeps its confirmed queued
      events. They become dead letters only when its connection closes
      (`lineage/0073:14`).
    - A restart of the server closes each connection. Thus each ongoing queued event
      becomes a dead letter after the restart (`handbook/05:89`).
    - The queued event becomes a dead letter when the system records it, not when the
      connection closes. The next assignment pass in the consumer group records it
      (`lineage/0057:80`). Until then, the ongoing list shows it.
    - The old definition says "accepted", "complete" and "stopped". The code says
      "confirmed", "finalized" and "connection closed". "Stopped" is also wrong: an
      unregister makes no dead letter.
    - The first proposal said "its connection". "Its" can refer to the queued event. The
      definition now says "the connection of the consumer".
    - A handled dead letter is a state of a dead letter (`lineage/0146:38`). It is not a
      second concept.
    - Dead letter and expired are both end states of a queued event. One is an entry
      and one is not. The developer decides if that difference is correct.
  - **Assignment due time and assignment deadline:**
    - "Assignment" is the correct context word. Both times limit only the event
      assignment. They do not limit the confirmation, the processing or the
      finalization.
    - Only an unassigned queued event expires (`lineage/0118:29`, `lineage/0122:20`). A
      queued event that a consumer got before the deadline continues (`lineage/0122:4`).
    - A queued event that is released after its deadline expires (`handbook/06:32`).
    - ADR E04 says "must not start before a set time". "Start" there is the event
      assignment. The consumer starts the processing after its confirmation
      (`handbook/05:114`).
    - One event publication sets both times for each of its queued events
      (`lineage/0129:37`, `lineage/0028:32`).
    - A deadline exists only together with a due time (`lineage/0129:18`).
    - A queued event with an assignment due time is never assigned at its publication,
      also when the time has passed (`lineage/0028:19`). Only a pacer step assigns it
      (`lineage/0057:24`, `lineage/0150:28`).
    - Risk: "assignment deadline" also reads as "the deadline of an assignment", for
      example a time limit for the confirmation. The system has no such limit today.
    - Risk: in general English, "due" also means "not later than", as in "due date".
      Here it means "not before". The definition must say "earliest".
  - **Consumer group pace:**
    - The row is correct. The window slides (`lineage/0025:3`, `lineage/0057:114`).
    - The count has the event assignments from `event queued` (`lineage/0028:39`) and
      from `event assigned` (`lineage/0030:37`). An event assignment that was released
      still counts (`lineage/0030:35`).
    - The pace has no identity of its own. Its key is the name of the consumer group
      (`lineage/0025:17`). Thus SOP 0014 rule 1 can also read it as an attribute.
  - **Publication schedule:**
    - The row is correct. A publication schedule has a name, a stored event, a run due
      time, an interval and optional deadline seconds (`lineage/0132:9`).
    - The pacer makes each schedule run, one for each publication schedule in each
      pacer round (`lineage/0142:46`).
    - The term agrees with "event publication": a schedule run is an event publication.
  - **Event publication:**
    - The row is correct (`lineage/0035:18`). Three paths publish: the two publish entry
      points and a schedule run (`lineage/0140:35`).
    - "Publish" has no second meaning in the code or the SDK. The system notifies with
      `NOTIFY`, and the code says "notify" and "notification" there.
    - PostgreSQL has its own object named "publication", for logical replication. The
      repository does not use it. Thus the bare word collides with the platform, and the
      context "event" is necessary.
    - The routines do not say "publish". They say "insert and queue"
      (`lineage/0035:2`, `lineage/0129:2`). Only the role `publisher_log`, the comments
      and the messages say "publish".
    - Without a matching consumer group, a publication stores only the event
      (`lineage/0035:24`). The log then does not show that the event was published.
    - One message says "only a publication can append `event queued`"
      (`lineage/0008:96`). An index build request and an assignment pass also append
      these events (`lineage/0099:30`, `lineage/0057:235`).
  - **Log database:**
    - "Event database" has 17 uses in six documents, and it is in the title of ADR A12.
      "Log database" has no use.
    - Risk: "log database" reads as a database of the server log. The entry Log must
      already exclude that meaning.
    - The entries Kernel and Structure event say "the database". Thus there are three
      names for one thing.
    - "Event database" is already a word in context. The developer decides if the new
      name is necessary.
  - **More collisions:** each item gives the meanings in use and a proposed term in
    context.
    - **Due, as an adjective:**
      - "Due work" is work that has a due time, also before that time
        (`lineage/0120:3`, `handbook/06:20`).
      - "Not due yet" is work whose due time has not passed (`lineage/0056:8`,
        `handbook/04:45`).
      - A pg_cron run also "comes due" (`lineage/0103:5`).
      - Proposed: no term "due work". Write "a queued event with an assignment due
        time", and "its assignment due time has passed".
    - **`due_at`:** three event bodies and two SDK types have this name, with the two
      meanings.
      - Assignment due time: `event queued` (`lineage/0129:37`) and
        `logInsertAndQueueDueWithRetry` (`src/sdk/routines.ts:166`).
      - Run due time: `schedule registered`, `schedule run` (`lineage/0140:36`) and
        `Schedule.dueAt` (`src/sdk/system-events.ts:95`).
    - **Deadline:**
      - A time: `deadline_at` (`lineage/0129:9`).
      - A duration: `deadline_seconds` (`lineage/0132:21`, `src/sdk/system-events.ts:97`).
      - Proposed: "assignment deadline" only for the time. Describe the duration as "the
        seconds from the run due time to the assignment deadline". No term.
    - **Schedule:**
      - A publication schedule (`lineage/0132`).
      - A job schedule of pg_cron: `cron.schedule` and the structure event
        `job scheduled` (`lineage/0143:1`). The entry Structure event says "scheduled
        job".
      - An index build request: `concurrent index scheduled` (`lineage/0099:28`). The
        handbook already says "request" (`handbook/02:226`).
      - The scheduler: a client with `scheduler_log` (`lineage/0008:72`), and the
        scheduler of pg_cron (`handbook/01:55`).
      - "Scheduled work": pg_cron jobs in the title of ADR A12, but queued events with a
        due time in the title of RFC 0035.
      - The chapter "Scheduled events" also tells about queued events that no schedule
        published.
      - Proposed: "publication schedule", "job schedule" and "index build request".
    - **Pace and pacer:**
      - The consumer group pace (`lineage/0025`).
      - The pacer job, `consumer_queues_pace` (`lineage/0142:14`). It also runs the
        publication schedules, expires queued events and assigns queued events after
        their assignment due time. It does this also for a consumer group with no pace
        (`lineage/0141:44`).
      - "Pacers": the clients with the role `pacer_consumer_group` (`lineage/0008:64`).
      - The speed of the pacer steps: "the steps keep their pace" (`lineage/0142:45`).
      - Proposed: "consumer group pace" for the limit, and "pacer" only for the job. Do
        not call a client a pacer. The developer decides if the name "pacer" stays,
        because pacing is one of its four tasks.
    - **Run:**
      - A schedule run (`lineage/0140:36`).
      - One start of the pacer by pg_cron: "its next run" (`lineage/0142:25`).
      - A run of a pg_cron job (`handbook/01:62`).
      - Proposed: "schedule run" and "job run".
    - **Step and round:**
      - A step is one pass of the pacer for one consumer group (`lineage/0118:3`).
      - A round is one turn of the pacer loop: the schedule runs, then one step for each
        consumer group (`lineage/0142:6`).
      - RFC 0035 also uses "step" for the round (`rfc/0035:53`).
      - The handbook says only "round". But a message to a client says "the step"
        (`lineage/0008:59`).
      - Proposed: "pacer step" and "pacer round".
    - **Queue:**
      - The queue is of a consumer group (`handbook/05:22`). The names say "consumer
        queue": `consumer_queues`, `consumer_queue_read_*`, `reader_consumer_queue`.
      - "Queue" is also the verb for a schedule run that is set for a later time, with
        no queued event (`lineage/0138:4`, `lineage/0134:4`).
      - pg_cron also "queues" a job run (`lineage/0103:4`).
      - Proposed: "consumer group queue". Use "queue" as a verb only for a queued event.
    - **Waiting and unassigned:**
      - The index `consumer_queues_waiting` has only the unassigned queued events with
        no assignment due time (`lineage/0119:5`).
      - The unassigned list is "work that waits", and it has all of them
        (`lineage/0053:3`, `lineage/0056:8`).
      - In the pacer, `waiting` holds the items that failed (`lineage/0142:28`).
      - Proposed: "unassigned" is the name of the state. Do not use "waiting" as a
        second name.
    - **Assignment:**
      - One queued event to one consumer. The pace counts these (`lineage/0025:3`).
      - One decision for one event in several consumer groups, which gives one
        notification (`handbook/05:136`).
      - One run of the assignment routine, also when it assigns nothing: "the next
        assignment in a group finds it" (`lineage/0073:3`, `handbook/05:85`).
      - Proposed: "event assignment" for the first meaning. Name the system event for
        the second. Write "assignment pass" for the third.
      - "Gets", "receives", "goes to" and "delivered" mean "assigned" in the documents.
    - **Work:**
      - A queued event (`lineage/0026:13`).
      - The processing that a consumer does: "start the work only after the confirmation
        commits" (`handbook/05:114`), "the work can be done in part" (`handbook/05:161`).
      - What the pacer does: "the work that depends on time" (`handbook/05:188`),
        `on_time_work_event` (`lineage/0144:2`).
      - Proposed: "queued event" for the first. "Process" for the second, as in the entry
        Consumer. No term for the third.
    - **Events, in a pace:** the body field `events` and the column `pace_events` count
      event assignments, not events (`sql/9-init.sql:247`, `lineage/0025:11`). An event
      that is released and assigned again counts two times.
    - **Handle:**
      - A handled dead letter (`lineage/0146`).
      - "A consumer handles it as any other event", which means "processes"
        (`handbook/06:56`).
      - "The pacer handles a failed run" (`handbook/06:59`). The SDK also has a
        notification `handler`.
      - Proposed: "handle" only for a dead letter. Write "process" for the others.
    - **Complete, finish and accept:**
      - "Completed" means finalized (`handbook/05:107`). The SDK function
        `completeNotification` reads the values that a notification left out
        (`src/sdk/notifications.ts:92`).
      - "Finished", "unfinished" and "done" also mean finalized (`lineage/0017:10`,
        `lineage/0078:22`, `src/sdk/system-events.ts:115`).
      - "Accepted" means confirmed (`lineage/0045:3`).
      - Proposed: only "confirm" and "finalize" for the two acts of a consumer.
    - **Interval:**
      - The schedule run interval (`lineage/0132:20`).
      - The interval of a job schedule (`lineage/0103:4`).
      - `tcp_keepalives_interval` (`handbook/02:141`), and the SQL type `INTERVAL` of a
        latency (`lineage/0056:16`).
      - Proposed: "schedule run interval".
    - **Group:**
      - The handbook has "group" 48 times with no "consumer" before it, and "consumer
        group" 30 times.
      - It also has the "parameter group" of RDS (`handbook/01:30`) and "the group that
        includes all roles" (`handbook/02:127`).
      - Proposed: always "consumer group", as SOP 0014 rule 2 says.
    - **Publisher, and write, append and insert:**
      - "Publishers" are the clients with `publisher_log` (`lineage/0008:26`). The entry
        Producer already names such a client.
      - The entry Producer says "writes". The handbook says "appends or publishes"
        (`handbook/03:5`). The routines say "insert" (`lineage/0035:2`).
      - Proposed: "producer" for the client. The developer decides the one verb for an
        append.
    - **Expiry:** one comment uses "expiry" for a cache entry (`sql/5-procedure.sql:14`).
      It is a comment only. "Expired queued event" prevents the collision.
    - **Session and connection:** two words for one thing: "a session is one connection"
      (`lineage/0065:7`). The handbook uses both (`handbook/02:70`, `handbook/05:61`).
    - **Consumer:** the entry says "a client". The code says "a connection in a group"
      (`lineage/0017:3`). One client can have many connections.
    - **Derive:** the entry Projection says "derives". `system derived behavior` and
      "derivers" are about structure events (`lineage/0008:36`).
  - **Words with one meaning:** release, confirm, finalize, register, connection, owner,
    root, job, lock and window. Notes:
    - "Register" and "lock" always come with their object, for example `consumer group
      subscription registered` and `consumer_group_lock`.
    - "Version" is the contract version in the model. The handbook also uses the word
      for the engine and the extensions, with its usual meaning.
    - "Root" has one meaning. But the aggregate `system consumer coordination` has roots
      of three kinds: a consumer group, a schedule and an event (`lineage/0008:105`,
      `lineage/0035:43`). This belongs to RFC 0044.
  - **Check against SOP 0014:**
    - **Word limit:** each proposed term has three words or fewer.
    - **Rule 1:** the kinds in the table follow it. Three are open: consumer group pace,
      schedule run and pacer.
    - **Rule 2:** each term has its context. "Pacer" is one word, but it is not a common
      word with its usual meaning.
    - **Rule 3:** no proposed term is a synonym of an entry. Each accepted term removes
      the other words for its meaning, for example "work" for "queued event".
    - **Rules 4 and 5:** these rules are about the definitions. The drafts below name no
      table, interval or limit value.
    - "Queued event" and "consumer group queue" share the word "queue". Thus the draft
      for "queued event" does not use it.
  - **Draft definitions,** for the terms that can be entries:
    - **Consumer group pace:** A limit on a consumer group: at most a set number of
      event assignments in each time range of a set length.
    - **Consumer group queue:** All queued events of one consumer group, in the order of
      their event IDs.
    - **Dead letter:** A queued event that a consumer confirmed, but did not finalize
      before the connection of the consumer closed. No consumer gets it again.
    - **Event assignment:** The decision of the system that gives one queued event to
      one consumer.
    - **Event publication:** A write of an event to the log that also makes a queued
      event for each consumer group whose subscriptions select the event.
    - **Publication schedule:** A named instruction to publish one stored event at a
      first time, and then again at each fixed interval.
    - **Queued event:** One event for one consumer group, with the progress of that
      consumer group on the event. Each consumer group has its own.
    - **Schedule run:** One event publication that a publication schedule makes.
  - **Entries that the terms affect:**
    - **Consumer group** says "share the work". "Work" is the word that this RFC
      replaces.
    - **Consumer group** and **Subscription** say that each selected event goes to the
      consumer group. Only a published event does. An appended event goes to no consumer
      group (`handbook/03:21`).
    - **Consumer** says "each event goes to only one consumer". After a release, a
      second consumer gets the queued event (`lineage/0047:30`, `handbook/05:124`).
    - **Structure event** says "scheduled job". This is the job schedule, not the
      publication schedule.
  - **Not verified:**
    - The review read the code. It did not run the database or `make check`.
    - The review searched the code, the SDK, the handbook and the ubiquitous language.
      It did not search each ADR, RFC, SOP, guide and test for more collisions.
- **Decision (developer, 2026-12-02):** the proposals are accepted.
  - Claude Code decided the three open kinds: consumer group pace, schedule run and pacer
    are entries. The pacer is a part of the system, as the kernel is.
  - New entries: Consumer group pace, Consumer group queue, Event assignment, Event
    publication, Pacer, Publication schedule, Queued event and Schedule run.
  - Changed entries: Consumer, Consumer group, Dead letter, Structure event and
    Subscription.
  - The attributes and states have no entry. The documents use their terms in context:
    assignment due time, assignment deadline, expired queued event, run due time, schedule
    run interval, pacer step, pacer round, job schedule and index build request.
  - "Owner" and "administrator" also need a context (RFC 0049). New entries: **Log
    owner**, the role `owner_log`, and **Setup administrator**, the role that runs the
    administrator part of the setup. The documents use these two terms.
- **Open:**
  - Change the handbook to the accepted terms.
  - Decide if the code names change too, for example `schedule_next_due_at`,
    `log_insert_and_queue`, `pace_events` and the SDK types. SOP 0014 rule 6 asks for
    one commit for the code and the documents.
  - "Log database" or "event database": the handbook uses "event database" until the
    developer decides.
