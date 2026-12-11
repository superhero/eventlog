# eventlog

An event-sourced log on PostgreSQL 18 with plv8 and pg_cron. It is a prototype in
development.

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

## Next

- `docs/manual/handbook/`: how the system works, chapter by chapter.
- `docs/manual/guide/`: one guide for each use case.
