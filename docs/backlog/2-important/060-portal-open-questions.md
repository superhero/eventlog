As an administrator, I want the open questions of the admin portal answered, so that the
portal gets its approval and its last screens work.

Now RFC 0051 has no approved step, and RFC 0054 has five open questions. Two reads are not
built: the screens show the control, and the server returns an error that names the gap.
The notes of the portal night run (2026-12-07/08) have four more open points.

- **Source:**
  - [RFC 0051](../../canon/rfc/0051-admin-portal.md)
  - [RFC 0054](../../canon/rfc/0054-admin-portal-design.md)
- **Next step:** Ask the developer the open questions below, one at a time.
- **Done when:** RFC 0054 records an answer to each question and each open point, RFC 0051
  records the approval, and each answer is built or dropped.
- **Estimate:** 3 days.
  - 1.5 hours: ask the questions, and record the answers.
  - 6 hours: build the answers to questions 2 to 6.
  - 4 hours: build the two reads, if the developer wants them.
  - 2 hours: an idle limit of the sessions.
  - 2 hours: a trusted `X-Forwarded-For` setting for the sign-in limit.
  - 3 hours: `COMMENT ON` statements for the projections in the lineage.
  - 3 hours: the events of a dispatcher trigger in the triggers of a projection.
  - 1.5 hours: run `make check-portal`. Fix the findings.

Open questions of RFC 0054 (question 1 is answered: Svelte with Vite):

- **Question 2:** does the Sign-in password get an eye button?
- **Question 3:** does "Last event" in the roots list keep its name?
- **Question 4:** does the DLQ diff show a percent or a count?
- **Question 5:** does the pace of a new subscription get "No limit" by default?
- **Question 6:** does the contract form get a "Major change" field?

Not built (RFC 0051): the weekly samples of the projection sizes, and the query counts and
p95 of each projection.

Open points of the night run:

- **Idle sessions:** a session has no idle limit. Its pool stays open until the sign-out or
  a restart of the server.
- **Sign-in limit:** the key is the address and the login. An attacker behind the same proxy
  can lock one login for 5 minutes. A trusted `X-Forwarded-For` setting would fix it.
- **Projection descriptions:** the catalog has no `COMMENT ON TABLE`, so the portal shows no
  description. Option: `COMMENT ON` statements in the lineage.
- **Triggers of a projection:** a dispatcher trigger, for example `on_time_work_event`,
  lists all its events, not only the events that reach the table (`src/sdk/catalog.ts`).
