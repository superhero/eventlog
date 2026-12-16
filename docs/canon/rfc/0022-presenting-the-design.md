# RFC 0022: Presenting the design

2026-11-16 · Updated 2026-11-29 · Developer and Claude Code · Outcome: open, notes for a
presentation

How to present the solution: each property, the problem it solves, the evidence, and its
limits. A–G and O–Q are from the developer. H–N are added from the work so far.

## Properties

### A. Auditability

- **Problem:** what happened, and in which order, must be traceable after the fact.
- **How:** every change of state is an event in one log. The UUIDv7 event IDs give a total
  order, and projections apply events in that order (ADR B02). Each event also records
  its session user. No role gets the privilege to update or delete events (ADR B01, C01).
- **Limits:** reads are not logged. The table owner or a superuser can still change the
  tables directly, because no trigger blocks it.

### B. Flexibility

- **Problem:** a state model is wrong or too small, and the history is already written.
- **How:** all state is built from the event log. Change how the state is built, then
  rebuild it in a new database from the history. Add a new view later from the same
  events. So a first version can stay minimal: "we can always add that later".
- **Evidence:** the structure (tables, functions, indexes), the append entry point too, is
  also events (ADR B04, RFC 0037). A kernel-only database rebuilds the same catalog from
  them (`qa/replay-structure.js`).
- **Limits:** a large history takes time to rebuild. After deployment, a kernel change is
  an event where the append path allows it. Otherwise it needs a migration, which is not
  designed yet.

### C. Replay

- **Problem:** see again what an event, or a sequence of events, did.
- **How:** apply recorded events again, in their order, to a database. All of them, one
  stream, or one event.
- **Limits:** a replay onto a state that already records an event fails (ADR B02).

### D. Replay with modification

- **Problem:** what if an event had been different, or a bad event had been correct?
- **How:** change events on their way into an isolated replay, for example a corrected body
  or a newer contract version. The log itself never changes.
- **Limits:** a modified event must still match a contract in the replay database. Not
  built yet.

### E. A/B testing

- **Problem:** what would another set of logic have done with the same events?
- **How:** replay into an isolated database that has the alternative logic. Limit the
  replay to the streams, or the events, that the alternative logic reacts to. Then compare
  its result with the real result.
- **Limits:** decisions are recorded as events, for example which consumer got which event.
  A replay repeats the recorded decisions. To test another decision rule, replay only the
  inputs (publications, registrations) through the alternative entry points. Not built
  yet.

### F. Regression tests from real history

- **Problem:** a code change can break what already worked.
- **How:** replay the recorded history through the new code, then compare the result with
  the current state. If they are equal, the new code reaches the same result. If they are
  different, each difference is either a corruption that the change fixes or one that it
  causes. A person decides which.
- **Evidence:** `make check` does this for the structure and contract events.
- **Limits:** the full stream is not replayed yet. Production history can contain personal
  data, so a regression database needs the same protection as production.

### G. Shadow run (alpha and beta)

- **Problem:** how will the next version (beta) behave on real traffic, before it replaces
  the current version (alpha)?
- **How:** beta rebuilds its state from alpha's history, then follows the same live events
  as alpha. At each point, beta's state shows what alpha's state would be with the new
  logic. A comparison over time shows where the two versions diverge, before the switch.
- **Limits:** beta must not notify consumers or append decisions to the real stream.
  Not built yet.

### H. Valid data at write time

- **Problem:** producers write malformed data, and consumers find out too late.
- **How:** each event is validated against a registered contract (JSON Schema) before it is
  stored. Contract versions are immutable (ADR D01–D03).

### I. Delivery without polling

- **Problem:** consumers poll, or two consumers process the same work.
- **How:** consumer groups subscribe by pattern. Each event goes to one online consumer of
  each group, with a notification after the commit (ADR E01–E03). A consumer is its
  connection (ADR B05). Unconfirmed work goes to another consumer when its consumer
  unregisters or its connection closes, also when the client's host fails (RFC 0026–0028).
  Confirmed work stays with its consumer. A consumer starts work only after its
  confirmation commits, so no work is processed twice. If the connection closes first, the
  confirmed work becomes a dead letter (RFC 0029).
- **Evidence:** after a consumer process ends, its unconfirmed work goes to another
  consumer in 15 to 160 ms, while publications follow (RFC 0027).
- **Limits:** a failed host is found only when the TCP keepalives end its server process,
  after about 60 s with the defaults (RFC 0028). Over a Unix-domain socket, the keepalives
  do nothing. The closure is found at the next assignment of the group.

### J. Stuck work is visible, not guessed

- **Problem:** a job decides that work is late, but only the consumer knows how long it
  takes.
- **How:** no job guesses. Four lists show work that waits for a consumer, unconfirmed
  work by latency, confirmed work that is not finalized, and dead letters: confirmed work
  whose consumer closed before it finished. They filter by subject, group and consumer
  (RFC 0021, 0023, 0029).
- **Handled:** the group's service marks a dead letter as handled. It leaves the list, and a
  filter shows it again (RFC 0029, 2026-11-29).

### K. Least privilege

- **Problem:** clients change state in ways that are not checked.
- **How:** writes go only through controlled entry points. Each role has one capability.
  Nothing is granted to PUBLIC. The caller's session cannot change an entry point (ADR
  C01–C04). No client publishes a system event or changes a system contract. Clients
  append consumer events, such as "event finalized", only through the consumer entry
  points and their checks (RFC 0032).

### L. Failures are recorded

- **Problem:** a failed write disappears with its rolled-back transaction.
- **How:** the failure is recorded in a separate transaction and is reported (ADR B03).

### M. Plain PostgreSQL

- **Problem:** new infrastructure to operate.
- **How:** one PostgreSQL database with extensions that Amazon RDS supports. No custom build
  (ADR A02).
- **Evidence:** the `dblink` loopback for failure records was checked against the AWS
  documents and reports, not on a live instance (RFC 0006). RDS supports `dblink` 1.2,
  and enforces TLS by default. A local test records a failure with TLS off and with TLS
  required, so both modes work.
- **Limits:** the system has not run on a live RDS instance. On RDS, the loopback host can
  need the instance endpoint instead of `127.0.0.1`. A live test is not planned. The
  connection check needs `pg_read_all_stats`. Time rules (P, Q) and index builds on full
  tables need pg_cron, which RDS supports after a parameter group change and a reboot
  (RFC 0031, RFC 0035). Adding pg_cron follows SOP 0008.
- **Note (2026-12-16):** RFC 0041 removed `dblink` and the loopback, so the failure records
  and the loopback host do not apply now. A live test on RDS is planned (RFC 0049, "Not
  done").

### N. Measured at scale

- **Problem:** history grows without limit and makes writes slower.
- **How:** about 1,500 publications per second, flat from 1,000 to 10,000,000 rows of queue
  history. Reads of the lists take about 0.3 ms at p95 (RFC 0021). These figures are from
  one local machine, not from RDS, and from the benchmark before it used realistic
  consumers (RFC 0027). They need a new run.

### O. Measured impact of another design

- **Problem:** how much faster, slower or more costly would the system have been if it was
  built in a different way, with the load that it really had?
- **How:** replay the recorded history, or only its inputs, into isolated databases, one
  for each design. Measure each design in isolation and overall (ADR A09): time and
  database CPU for each event, and the changed step alone. The difference is the impact of
  the design on the real workload, not on a synthetic one. E compares results. O compares
  cost.
- **Evidence:** today the benchmarks use synthetic workloads (SOP 0006). For example,
  without the validator cache, validation is about 1.2 times slower in isolation, with no
  measurable difference overall (RFC 0016).
- **Limits:** not built yet. A replay has no idle time and not the same concurrency as
  the real traffic. So it measures cost and throughput, not the latency that users saw.
  A replay repeats the recorded decisions, unless only the inputs are replayed (see E).

### P. Pacing

- **Problem:** a consumer, or a service behind it, must not handle more than a set amount
  of work in a time range, for example 5 events each second.
- **How:** a consumer group gets a pace from an event: at most a set number of assignments
  in any window of a set number of seconds. A publication assigns at once while the window
  allows. Work above the pace waits in the queue, and shows in the list of waiting work
  (J). One system job assigns it when the window allows (RFC 0035, ADR E04).
- **Model:** a decision that reads the clock is made only in the live path, and stored as
  an event. Pacing and scheduled work (Q) share this rule.
- **Evidence:** pgTAP tests of the window, and a replay test: a paced and scheduled history
  replays to the same queue, and decides nothing again (RFC 0035).
- **Limits:** the pace under load is not measured yet (RFC 0035). The job restarts each
  minute, so waiting work can wait about 5 s more then.
- **Note (2026-12-16):** RFC 0035 measured the pace under load on 2026-11-29: in all 9 cells
  of the paced workload, the window maximum equals the pace.
- **Developer:** the pace must not need state-like conditions in triggers. Each event must
  still map to one simple outcome. The window times come from event IDs, so this holds
  (RFC 0036, PS11).

### Q. Scheduled work

- **Problem:** work must start at a set time, or again at set times, not when an event
  is written.
- **How:** an event can be published with a due time, and an optional deadline. A schedule
  stores its event once. At each run, the system job publishes the stored event as a normal
  event, and then records the run, so the stream shows who defined the event and when it
  ran. Each run is delivered like other work, to one consumer of each group. Work that is
  not assigned by its deadline expires, and has its own list (RFC 0035, ADR E04).
- **Evidence:** pgTAP tests and a probe of the live job: missed runs all run, in order, and
  a replay creates no new runs (RFC 0035).
- **Limits:** a due time is the earliest time, not an exact one. After downtime, missed
  runs and due work come at once, limited only by a pace.
