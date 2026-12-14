As an operator, I want no client login to stop a server process through plv8, so that one
login can never end all connections.

Now a `plv8.prepare` after a call of `connections_identify` (plv8, `SECURITY DEFINER`) in
one plv8 call stops the server process with signal 7 or 11, and PostgreSQL restarts. No
file revokes `USAGE` on the language plv8 from `PUBLIC`, and `connections_identify` is
granted to `writer_log` and `publisher_log`. Thus a writer login can probably do this in a
`DO` block. No run has proven it.

- **Source:** [RFC 0059](../../canon/rfc/0059-make-target-tests.md), "Server crash in the
  validation step"
- **Next step:** In a disposable database, run the pattern in a `DO` block as a writer login.
- **Done when:** a test proves that a writer login cannot stop a server process with this
  pattern, for example after `REVOKE USAGE ON LANGUAGE plv8 FROM PUBLIC`, and
  `make check` passes.
- **Estimate:** 1 day.
  - 2 hours: prove or reject the crash as a writer login.
  - 3 hours: revoke the usage, grant it to the log owner, and check that RDS permits it
    (ADR A02).
  - 2 hours: a pgTAP or SDK test, and `make check`.
  - 1 hour: record the result in RFC 0059 and ADR C01.
