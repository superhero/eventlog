As the developer of this project, I want the local database to be `eventlog` with the setup
login `eventlog_admin`, so that the make targets reach the local database.

Now the local database still has the old name `events` and the old setup login. The code
uses `eventlog` and `eventlog_admin` (RFC 0058). `make reset` fixes this, but it deletes
the local data.

- **Source:** [RFC 0058](../../canon/rfc/0058-central-configuration.md)
- **Next step:** Ask the developer to approve `make reset`.
- **Done when:** `make psql` opens the database `eventlog` as `eventlog_admin`.
- **Estimate:** 30 minutes.
  - 15 minutes: run `make reset`.
  - 15 minutes: run `make psql`, and check the name and the login.
- **Approval:** needed, because `make reset` deletes the local data.
