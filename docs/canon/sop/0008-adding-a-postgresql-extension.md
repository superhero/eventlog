# SOP 0008: Adding a PostgreSQL extension

Serves: ADR A02, A05, A06, B04

## Intent

Every extension must work the same locally, in QA and on Amazon RDS, and be added for a
recorded reason.

## Steps

1. **Propose it.** Write an RFC: what the extension is for, how it will be used, and the
   alternatives. Extensions under consideration are listed in
   `.agents/notes/considered-extensions.md`.
2. **Check RDS.** Confirm that Amazon RDS supports it for the project's PostgreSQL major
   version, and note the version RDS offers. Without RDS support, stop (ADR A02).
3. **Decide scope.** Deployed (part of the system) or QA only (a development tool). Record
   the decision, and why, in an ADR.
4. **Install it in the image** at the RDS version:
   - contrib extensions are already present;
   - packaged extensions are installed in the stage matching the scope: runtime for
     deployed, `qa` for QA only;
   - extensions without a package are compiled in a build stage, as plv8 is;
   - an extension that is not accepted yet gets a Dockerfile of its own on top of the QA image, as
     `qa/Dockerfile.hint-plan`. So it cannot enter the other images, and the benchmark seeds stay
     valid (RFC 0040).
5. **Configure it in the image** if it needs preloading or settings, so every new cluster
   (Compose, QA, benchmarks) gets the same values. Record the matching RDS parameter group
   values in the RFC.
   - pg_cron: `cron.max_running_jobs` is the number of jobs that run at once. Each one is a
     background worker, inside `max_worker_processes` (8 by default). Count the jobs that
     run for a long time, and add one for each short job that can run with them. Now: 5,
     for the index builder, the pacer, a build, a second build when the index builder
     failed during a build, and the connection watcher (RFC 0031, RFC 0035, RFC 0057).
     The schedule of each system job is in its `job scheduled` lineage event, for example
     `lineage/0181-connection-watcher-job.sql`. A job over
     the limit does not start while the others run. Change the value in the `Dockerfile`, in the QA
     check in `qa/integration.js` and in the RDS parameter group together.
6. **Create it.** Deployed: in `sql/1-extensions.sql`, before the revokes. The setup
   administrator runs this file, because the log owner cannot create an extension
   (RFC 0049). QA only: in the QA harness.
7. **Restrict it.** `sql/1-extensions.sql` revokes the routines of the extensions in
   `public` from PUBLIC. Revoke an extension schema from PUBLIC there too, as for `cron`.
   Grant nothing to the writer roles unless an ADR says so.
8. **Grant it to the log owner.** If the system calls its routines, grant EXECUTE on them
   to `owner_log` in `sql/1-extensions.sql`, as for ltree. For an extension schema, also
   grant USAGE and only the table privileges that the system needs, as for `cron`.
   Otherwise the entry points and the pg_cron jobs fail with SQLSTATE 42501. A GRANT or a
   REVOKE without its privilege gives only a warning, so add each revoke and grant to the
   check at the end of the file, which stops the setup.
9. **Verify it.** Add a QA check that fails if the extension, its version or its settings
   are not as decided. For an extension with its own schema, such as `cron`, also check
   that PUBLIC has no usage of it.
10. **Validate.** `make images`, then `make check`. A local database picks up new settings
    only after `make reset`.
11. **Clean up.** Remove it from the considered list, and update the RFC with the outcome.
