# ADR E04: Time decides work only in the live path

Status: Accepted · 2026-11-29 (RFC 0035)

## Context

Some work must not reach a group faster than a set pace, must not start before a set time,
must not start after a deadline, or must start again at set times (RFC 0022, P and Q). A
decision that reads the clock gives another answer when it runs again, so a replay could
not repeat it (ADR B02). The first design had this fault in eleven places (RFC 0036,
PS1–PS11).

## Decision

- **Base rule.** Projections never read the clock and never create jobs. A decision that
  depends on the clock is made only in the live path, and is stored as an event. A replay
  applies the stored event and never decides again. A time that a later decision needs,
  such as a due time, is stored in the event when it is appended.
- **Pace.** A paced group gets at most a set number of assignments in any window of a set
  number of seconds: a sliding window, with no credit. A released assignment stays in the
  window, so the pace limits the work that was delivered.
- **Due time and deadline.** A due time is the earliest time that work may be assigned. A
  deadline is the latest. Work that is not assigned by its deadline expires, with an event
  of its own, and waits no more.
- **One system job** assigns paced and due work, expires work and runs schedules. It is
  part of the structure (ADR A12, ADR B04).
- **Schedules.** A schedule publishes one stored event at a due time, and again after each
  interval. Each run publishes a normal event, and then an event that records the run.
  Missed runs all run, in order.
- **Rights.** Pacing a group and registering a schedule are capabilities of their own
  (ADR C04).

## Consequences

- A replay gives the same queue, and creates no runs, assignments or expiries.
- A due time is a lower bound. Work runs as soon as possible after it, within the pace.
  After downtime, the job assigns all due work and runs all missed runs, limited by the
  pace. Due work is assigned in the order of the due times (RFC 0062).
- The job is one long-lived worker of the scheduler (SOP 0008).
- Whether the pace holds under load is measured in RFC 0035.
