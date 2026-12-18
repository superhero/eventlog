# eventlog

An event-sourced log on PostgreSQL 18 with [plv8](https://plv8.github.io/) (JavaScript
in PostgreSQL) and pg_cron. It is a prototype in development.

This page tells you how to run the system on your own machine. All work goes through
`make`. `make help` lists each target.

## Prerequisites

- Docker, with Docker Compose.
- GNU Make.
- Node.js 24 and npm.

## Steps

1. Build the images. The first build compiles plv8 and can take one hour.

   ```sh
   make images
   ```

2. Start the database on `localhost:5432`. The first start creates the system.

   ```sh
   make up
   ```

3. Open a SQL shell on the database.

   ```sh
   make psql
   ```

4. Optional: start the admin portal on <http://localhost:8080>. Sign in with a database
   login. Stop the portal with Ctrl+C.

   ```sh
   make portal-up
   ```

5. Stop the database. The data stays.

   ```sh
   make down
   ```

## If something fails

- `make logs` shows the database log.
- `make reset` deletes all local data and creates the system again.
- `make check` runs the tests in disposable containers. It does not touch your database.

## Learn more

Guides, one for each use case:

- [Create a saga](docs/manual/guide/create-a-saga.md)
- [Prevent a second side effect](docs/manual/guide/prevent-a-second-side-effect.md)
- [Rebuild a projection](docs/manual/guide/rebuild-a-projection.md) (planned)
- [Trace an incident](docs/manual/guide/trace-an-incident.md) (planned)

The handbook, how the system works, chapter by chapter:

1. [Prerequisites](docs/manual/handbook/01-prerequisites.md)
2. [Setup](docs/manual/handbook/02-setup.md)
3. [Write events](docs/manual/handbook/03-write-events.md)
4. [Read from projections](docs/manual/handbook/04-read-from-projections.md)
5. [Consume events](docs/manual/handbook/05-consume-events.md)
6. [Scheduled events](docs/manual/handbook/06-scheduled-events.md)
