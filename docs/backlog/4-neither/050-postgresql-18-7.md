As the developer of this project, I want the image on PostgreSQL 18.7 without the QA package
pins, so that QA uses the current pgdg builds. This waits until RDS lists PostgreSQL 18.7
(ADR A02).

Now the image uses `postgres:18.6-bookworm`. The pgdg index lists only the newest builds,
and they need a newer PostgreSQL than 18.6. So the `Dockerfile` pins the 18.6 builds.

- **Source:**
  - [ADR A02](../../canon/adr/A02-amazon-rds.md)
  - [SOP 0008](../../canon/sop/0008-adding-a-postgresql-extension.md)
- **Next step:** Check whether RDS lists PostgreSQL 18.7, and which plv8 and pg_cron
  versions it has.
- **Done when:** the image uses PostgreSQL 18.7, the `Dockerfile` has no 18.6 pins, plv8 and
  pg_cron match RDS on 18.7, and `make check` passes.
- **Estimate:** 3 hours.
  - 30 minutes: check the RDS versions of PostgreSQL, plv8 and pg_cron.
  - 1.5 hours: change the `Dockerfile`, and build the image.
  - 1 hour: run `make check`, fix the findings, and record the result.

The 18.6 pins in the `Dockerfile`: `postgresql-server-dev-18` 18.6 in the `pg_cron` stage,
and `pgtap` 1.3.4 and `plpgsql-check` 2.10.16 in the `qa` stage. `qa/Dockerfile.tools` has
no PostgreSQL pin. plv8 3.2.4 and pg_cron 1.6.7 match RDS for PostgreSQL 18.
