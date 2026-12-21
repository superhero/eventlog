# RFC 0051: Admin portal

2026-12-04 · Developer and Claude Code · Outcome: open, tools decided (RFC 0054), no step approved

## Goal (developer, 2026-12-04)

- A web portal to administrate the event log through the SDK (RFC 0046).
- The code is TypeScript, in `src/portal/`, next to `src/sdk/` and `src/plv8/`.

## Method (developer, 2026-12-04)

- The portal grows in small steps. The developer approves each step before the next
  step starts.
- This RFC holds the notes of Claude Code. Claude Code changes it without approval, when
  the understanding improves. Only the code of the portal needs approval.

## Findings (Claude Code)

1. **The SDK cannot run in a browser.** The SDK calls PostgreSQL through node-postgres.
   A browser cannot open a PostgreSQL connection. Thus the portal needs a server part that
   uses the SDK, and a browser part that calls the server part.
2. **The database credentials must stay on the server part.** The browser never gets a
   connection string.
3. **The SDK has no reads for the state.** The SDK reads events (`eventRead`) and the
   queue (`consumerQueueRead*`). It has no function that lists the contracts, the
   subscriptions, the consumer groups or the schedules. A portal that shows them needs new
   routines and SDK functions, or reads of the projections (handbook 04).
4. **Access follows the granular roles (ADR C04).** Each action of the portal needs a
   permission role. Examples:

   | Action                                          | SDK function                               | Permission role                                              |
   | ----------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------ |
   | Read an event                                   | `eventRead`                                | `reader_log`                                                 |
   | Show the queue and the dead letters             | `consumerQueueRead*`                       | `reader_consumer_queue`                                      |
   | Register or remove a contract or a subscription | `registerContract` and the other helpers   | `writer_log` or `publisher_log`                              |
   | Pace or unpace a consumer group                 | `paceConsumerGroup`, `unpaceConsumerGroup` | `pacer_consumer_group`, with `writer_log` or `publisher_log` |
   | Handle a dead letter                            | `consumersHandleDeadLetterWithRetry`       | `writer_log` or `publisher_log`                              |
   | Register or remove a schedule                   | `registerSchedule`, `removeSchedule`       | `publisher_log` and `scheduler_log`                          |
   | Schedule an index                               | `concurrentIndexesScheduleWithRetry`       | `indexer_log`                                                |

## Answers (developer, 2026-12-04)

1. **Users and location.** Each organization that uses the event log installs the portal in
   its own stack. The portal is a Docker image.
2. **Database identity: option A.** Each user signs in with an own database login. The
   database enforces the rights (ADR C04).
3. **Scope: the full system.** The portal administrates all that the system can do, not
   only the reads. Nothing is "later" by default.
4. **Everything goes through the SDK.** The portal calls only the SDK. When the SDK cannot
   do an action, the SDK gets the function first, and the database gets the routine when
   it needs one.

## Decisions (Claude Code, 2026-12-04)

These follow from the answers and the existing patterns. Claude Code changes them when a
step shows a better way.

- **One image.** A server part in Node.js uses the SDK, and the browser shows its pages. The
  image `eventlog-portal` holds both parts. How the pages are made is open (see
  "Tools").
- **Configuration from the environment.** The standard libpq variables (`PGHOST`, `PGPORT`,
  `PGDATABASE`, `PGSSLMODE`, `PGSSLROOTCERT`) name the database. The image holds no login
  and no password.
- **Sign-in.** The user gives a database login and its password. The server part opens a
  connection pool for that login. A failed connection is a failed sign-in. Each refused
  sign-in gets the same message, and the server log has the reason ("Technical decisions").
- **Credentials stay on the server part.** The browser gets only a session cookie. The
  server part keeps the connection of the session until sign-out.
- **TLS.** The organization puts the portal behind its own TLS proxy. Thus the portal
  listens on HTTP. Only the local make target turns off the `Secure` flag of the cookie.
- **Requests that change data** need a JSON body and an `Origin` header that equals the
  host of the portal. With `SameSite=Strict`, this stops cross-site requests.
- **The rights.** The portal shows each action. The database decides if the login can do
  it. A refused action shows the error of PostgreSQL (ADR B03). The portal never connects
  as `owner_log` or as the setup administrator (ADR C04, RFC 0049).
- **Tests.** The server part gets Vitest features in `tests/portal/`, against a
  PostgreSQL container, as the SDK does (RFC 0047).

## Tools

**Decided (developer, 2026-12-07):** Svelte for the browser part, Apache ECharts for the
charts and Playwright for the browser tests ([RFC 0054](0054-admin-portal-design.md)). Thus
the pages follow option B, with Svelte. The tables below are the options that Claude Code
gave before the decision. Claude Code recommended the first row of each table. ADR A08
counts: each new package needs a clear reason.

**How the pages are made:**

| Option                                           | What it is                                                                                                      | For                                                                                              | Against                                                         |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| A. Server-rendered HTML, plus htmx               | The server part makes each page in TypeScript and calls the SDK. htmx (one small file) updates parts of a page. | One language and one place for the logic. No browser state, no API layer to keep in step. Small. | Rich editors (schema, batch rows) need some plain browser code. |
| B. Single-page app with React or Preact          | The browser part renders all. The server part is a JSON API over the SDK.                                       | Common for admin tools, rich widgets.                                                            | Two layers: an API and a client. More packages, larger build.   |
| C. Plain TypeScript in the browser, no framework | As B, without a framework.                                                                                      | No framework package.                                                                            | Much hand-written DOM code for many screens.                    |

**The other tools:**

| Part                      | Recommendation                                                             | Alternative                           |
| ------------------------- | -------------------------------------------------------------------------- | ------------------------------------- |
| HTTP server               | `node:http`, no package                                                    | Fastify or Hono                       |
| HTML templates (option A) | Tagged template literals with escaping, in TypeScript                      | JSX compiled by esbuild to strings    |
| Styles                    | One plain CSS file, no CSS framework                                       | Tailwind                              |
| Build                     | esbuild and tsc, which the project already uses                            | Vite (already a dependency of Vitest) |
| Server tests              | Vitest and quickpickle features against a PostgreSQL container, as the SDK | –                                     |
| Browser tests             | Playwright for the main flows, one new dev dependency                      | None for now                          |
| Image                     | `node:24-alpine`, a non-root user, only the built files                    | Distroless Node                       |

## Wireframes (2026-12-04)

- **Round 1** drew 7 screens at once. The developer asked for fewer screens per round, with
  more care for each. Round 1 stays as a reference.
- **Round 2** started with 3 screens: sign-in, overview and logins. It now has 9 screens.
  The developer asked to remove all that Claude Code added beyond the bare screens, such
  as session policies and help text. The developer directs the content from this base.
- **Design.** [RFC 0054](0054-admin-portal-design.md) holds the design of each screen and
  the rules of the developer: the layout, the style, the patterns, the charts and the
  passwords.

## What the database did on 2026-12-04 (Claude Code)

The full portal covers each entry point. "Missing" marks the reads that the database did
not have on that date (finding 3). The "Database part" table below lists the reads that
were built since.

| Area                              | Read                                                           | Change                                                         | Permission role                                          |
| --------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------- |
| Events                            | `event_read` by ID. Missing: a list by aggregate, root or time | Append, publish, publish with a due time, and the batch forms  | `reader_log`, `writer_log`, `publisher_log`              |
| Contracts                         | Missing                                                        | Register, remove                                               | `writer_log` or `publisher_log`                          |
| Consumer groups and subscriptions | `consumer_queue_read_groups`                                   | Register and remove a subscription                             | `writer_log` or `publisher_log`                          |
| Pace                              | Missing                                                        | Pace, unpace                                                   | add `pacer_consumer_group`                               |
| Schedules                         | Missing                                                        | Register, remove                                               | `publisher_log` and `scheduler_log`                      |
| Queue                             | Ongoing, unconfirmed, unassigned, expired, dead letters        | Handle a dead letter, finalize an event                        | `reader_consumer_queue`, `writer_log` or `publisher_log` |
| Consumers and connections         | `connections_current` only. Missing: the registered consumers  | Register, unregister, confirm (consumer work, not portal work) | `writer_log` or `publisher_log`                          |
| Derived behavior                  | Missing                                                        | Append structure events                                        | `deriver_log`                                            |
| Concurrent indexes                | Missing                                                        | Schedule a build                                               | `indexer_log`                                            |

- **New reads.** Each missing read is a new routine and SDK function, by SOP 0002 and the
  pattern of `consumer_queue_read_*`. ADR C04 asks for a new permission role for a new
  capability. Claude Code proposes one role, `reader_structure`, for the contracts,
  subscriptions, paces, schedules, derived behavior and index builds.
- **Consumer administration.** Register, unregister and confirm act on the connection of the
  caller (ADR B05). In the portal, the caller is a pool connection of the portal, so these
  calls do not fit. The administrator needs to act on another consumer: list the
  registered consumers, unregister a stuck consumer and release its work. These are new
  entry points, with their own permission role (ADR C04).
- **Login administration.** List the logins and their permission roles, create and remove
  a login, set a password, and grant and revoke permission roles. Roles belong to the
  cluster, so these are SDK functions that run `CREATE ROLE` and `GRANT` as the caller,
  not routines of the event database. PostgreSQL decides: since version 16, a CREATEROLE
  login grants only the roles that it holds with the ADMIN option.
- **Security limit of login administration (RFC 0049).** A structure event can create a
  trigger or a function that runs with the rights of the role that connects. A login with
  CREATEROLE must thus never connect to the event database. The portal connects such a
  login only to another database of the cluster, and only for login administration. Thus
  an administrator uses two logins: one for the event database and one for the logins.
- **Limited users** need nothing of their own. A limited user is a login with fewer
  permission roles. The portal reads the roles at sign-in and hides the actions that the
  login cannot do. The database still refuses them.

## Proposed steps (Claude Code)

Each step is one approval. A step marked "database" adds routines, pgTAP tests and SDK
functions, and no portal code. The order can change.

1. **Skeleton and sign-in.** `src/portal/` with the two parts, the Docker image, a make
   target that builds it and a make target that starts it next to the local database. The
   user signs in with a database login. The page shows the login and its permission roles,
   and hides the areas that the roles do not allow.
2. **Queue.** The ongoing, unconfirmed, unassigned and expired work, the dead letters and
   the consumer groups. Handle a dead letter, finalize an event.
3. **State reads (database).** The missing reads of the table above, the database gaps of
   RFC 0054, and `reader_structure`.
4. **State.** Contracts, subscriptions, paces, schedules, derived behavior and index
   builds: list, register and remove.
5. **Events.** Read an event by ID, list the events, and append or publish one event or a
   batch, with or without a due time.
6. **Consumer administration (database).** List the consumers, unregister another consumer
   and release its work.
7. **Consumers.** The views and actions of step 6.
8. **Logins.** The SDK functions and the views of login administration, on a second
   connection to another database of the cluster.

## Technical decisions (Claude Code, 2026-12-07)

The developer asked for the full portal of RFC 0054 in one autonomous run, with a review
loop at the end. Thus all steps are built together. The decisions:

**Layout of the code:**

| Part          | Place                    | Build                                                                           |
| ------------- | ------------------------ | ------------------------------------------------------------------------------- |
| Server part   | `src/portal/server/`     | esbuild bundles it, with `pg` and the SDK, into one file. tsc checks the types. |
| Browser part  | `src/portal/web/`        | Svelte 5 with Vite (open question 1 of RFC 0054: Svelte with Vite).             |
| Output        | `build/portal/`          | `server.js` and the static files in `web/`.                                     |
| Server tests  | `tests/portal/*.feature` | Vitest and quickpickle, on a disposable database, as the SDK.                   |
| Browser tests | `tests/portal/browser/`  | Playwright with the installed Google Chrome, so no browser download.            |
| Image         | `src/portal/Dockerfile`  | `node:24-alpine`, a non-root user, only `build/portal/`.                        |

**Server part:**

- `node:http`, no package. A JSON API under `/api/`, and the static files of the browser
  part. Each other path returns `index.html`.
- **Session.** A random 32-byte ID in a cookie: `HttpOnly`, `SameSite=Strict`, `Path=/`
  and `Secure`. Only `make portal-up` turns off `Secure`, for local HTTP. The server keeps
  one connection pool for each session, in memory, until sign-out.
- **Change requests** are `POST` with a JSON body. The server refuses them when the
  `Origin` header is not the host of the portal, or when the content type is not JSON. Thus
  the TLS proxy must pass the `Host` header of the browser (nginx:
  `proxy_set_header Host $http_host`, which keeps the port; `$host` does not).
- **Headers.** A strict Content Security Policy (`default-src 'self'`), no framing, no
  MIME sniffing and no referrer. The fonts and icons are in the image, so the browser
  loads nothing from another host.
- **Sign-in.** The server connects first to the logins database (`PORTAL_LOGINS_DATABASE`,
  default `postgres`) and reads the attributes of the login:
  - A superuser cannot sign in. The portal never uses a superuser.
  - Each refused sign-in gets the same answer as a wrong password, so the answer does not
    tell that a password is correct. The server log has the reason.
  - A login with CREATEROLE gets a logins session. It sees only Logins and Profile, and
    never connects to the event database (security limit above).
  - Each other login gets an event session on the event database. The server reads the
    permission roles of the login, and the browser part hides the areas that they do not
    allow.
- **Sign-in refusals.** A routine that a deriver plants runs with the rights of the portal
  login (RFC 0049). Thus the server refuses a login with CREATEDB, REPLICATION, BYPASSRLS
  or CREATE on the event database, itself or through a role that it can reach. It also
  refuses a member of a superuser, of `owner_log`, or of a role with CREATEROLE (other than
  a login with CREATEROLE itself). The same applies to `pg_monitor`, `pg_read_all_stats`,
  `pg_signal_backend`, `pg_read_all_data`, `pg_write_all_data`, `pg_maintain`, the `pg_*`
  roles that read or write the server, and `rds_superuser`, `rds_password` and
  `rds_replication`. A login with NOLOGIN or an expired VALID UNTIL loses its session at
  the next request. Thus the setup administrator on
  Amazon RDS cannot sign in. A login with CREATE on the event database (or its owner) is
  refused too, because `owner_log` does not have CREATE there. For a login with CREATEROLE,
  only the memberships with SET or INHERIT count. The ADMIN-only memberships on the logins
  that it created do not count, because a logins session runs no deriver code.
- **Failed sign-ins.** Each refused sign-in gets the same answer, 401, after the same minimum
  time of 1 second. Each 401 counts in the limit, also a refused login with the correct
  password. Too many connections (of the login or of a database), a closed database and a
  missing database can come after the password check, so they get the same 401 and count too.
  Else the answer or the limit would tell that a password is correct. Only "too many clients"
  of the whole server comes before the password check, so it gives 503. After the password
  check, each failure of the connection to the event database gives the same 401. Another
  database error, for example a restart, gives 503 and does not count. A login with a
  control character or with more than 63 bytes gets 400 before the limit, because
  node-postgres does not check the startup packet.
- **Each request.** Before each API request, the server reads the attributes and the
  permission roles of the login again. The session ends when the login now gets a refusal,
  when its kind changed (it got or lost CREATEROLE), or when PostgreSQL refuses its
  password.
- **TLS to the database.** node-postgres does not read `PGSSLROOTCERT`, and it checks the
  host name for each mode. Thus the server reads `PGSSLMODE` and `PGSSLROOTCERT` itself,
  with the meaning of libpq. Amazon RDS needs its root certificate for `verify-ca` and
  `verify-full`. node-postgres cannot fall back to a connection without TLS. Thus
  `allow`, `prefer` and no `PGSSLMODE` (the libpq default `prefer`) use TLS, as `require`
  does. A database without TLS needs `PGSSLMODE=disable`.
- **Sign-in limit.** Ten failed sign-ins of one login from one address in 5 minutes. Then
  the server answers 429 until the window ends. Each attempt counts before the connection.
  A wrong current password on the Profile counts too.
- **Passwords.** The browser part generates each new password with
  `crypto.getRandomValues`: 64 characters. The server sends only a SCRAM-SHA-256 verifier
  to PostgreSQL, so the password is not in the statement and not in a server log. The
  server accepts only a new password of that form.
- **Revoke.** Since PostgreSQL 16, a revoke removes only the grant of the caller. When
  another grantor granted the role, the SDK reports that grantor as an error.

**Database part (step 3 and the gaps of RFC 0054):**

| Read                                                              | Routine or SDK function                                                                                                                       | Permission role                                |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Contracts, subscriptions, paces                                   | `structure_read_contracts`, `structure_read_subscriptions`, `structure_read_paces`                                                            | new: `reader_structure`                        |
| Online consumers                                                  | `consumer_queue_read_consumers`                                                                                                               | `reader_consumer_queue`                        |
| Roots and the timeline of a root                                  | `aggregate_read_roots`, `aggregate_read_events`                                                                                               | new: `reader_aggregate`                        |
| Overview charts                                                   | `statistics_read_events`, `statistics_read_dead_letters`, `statistics_read_assignment`, `statistics_read_paces`, `statistics_read_log_growth` | new: `reader_statistics`                       |
| Dead letters with the root, the event and a sort                  | `consumer_queue_read_dead_letters`, changed by RFC 0053 option A                                                                              | `reader_consumer_queue`                        |
| Projections: columns, keys, indexes, constraints, triggers, sizes | SDK reads of `pg_catalog`, which each login can read                                                                                          | none                                           |
| Logins                                                            | SDK functions that run `CREATE ROLE`, `GRANT`, `REVOKE` and `DROP ROLE` as the caller                                                         | CREATEROLE, with ADMIN on the permission roles |
| Profile: name, title and email of the own login                   | `login_profiles_save_with_retry`, `login_profiles_read`                                                                                       | new: `writer_profile`                          |

- Listing the events of a root is a new capability. `event_read` reads by ID only (ADR
  C04). Thus the roots and the timeline get their own role, `reader_aggregate`.
- The reads scan the log, because the log has no index by aggregate and root. An index or
  a roots projection changes the write cost, so the developer decides it after a
  benchmark (see the notes of the run). Later: the projection `aggregates` of RFC 0055 replaced
  the scan.
- **Profiles.** The developer chose an event with a projection (2026-12-07). The event
  "login profile saved" on the new system aggregate `system login` has the login as its
  root, and the body `{login, name, title, email}`. The table `login_profiles` keeps the
  last save of each login. Saving and reading the own profile is a capability of its own,
  so it has the new role `writer_profile` (ADR C04). The entry point takes the login from
  the session user, so a login saves only its own profile. `log_insert_with_retry`
  refuses the aggregate, and the aggregate reads refuse it, so the profiles stay private.
  `event_read` can still read a profile event by its ID, but no read gives these IDs. A
  dropped login keeps its row, so a new login with the same name sees the old profile
  until it saves its own. A login
  with CREATEROLE never connects to the event database, so it has no profile (501). The
  log keeps each save, so a later save with empty texts hides an email but does not
  remove it from the log.
- The roots have offset pages. RFC 0054 asks for keyset pages. Keyset pages help only with
  an index or a roots projection, so they wait for the same decision. Later: the roots have
  keyset pages in root order, without the sort by time and the count (RFC 0055).

**Not built in this run.** These need a decision of the developer. The screens show the
control, and the server returns an error that names the gap:

- The weekly samples of the projection sizes, and the query counts and p95 of each
  projection.

**Built after the developer's answers (2026-12-07):**

- **Handle a dead letter.** Any connection can handle a dead letter, not only an online
  consumer of the group. The portal handles it on its own connection, so the event
  references the portal session's connection and its login (ADR B05, RFC 0029).
- **Unregister another consumer.** The new entry point
  `consumers_unregister_other_with_retry (consumer_group_name, consumer_id)`, granted to
  `writer_log` and `publisher_log`, as the developer chose: no new role. It unregisters an
  online consumer and releases its unconfirmed work. The events reference the caller's
  connection. The ownership check moved from the projection into the entry points, so the
  hot path does not change.
- **Profile history.** The log keeps each save, as each event. Erasure for GDPR is a later,
  separate capability of the log, not of the profile. RFC 0067 compares the options.
- **Roots and timeline.** No index on the log. A roots projection, partitioned by aggregate
  and indexed by root, gets its own RFC and benchmark before it is built. Built as variant E
  of RFC 0055: one row for each event, partitioned by aggregate, keyed by the root.
