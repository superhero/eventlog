As an operator, I want to know what uses CPU in an idle database, so that I can size an RDS
instance.

Now a paused database container uses about 12 % of one core with no job running: 11.7 to
12.2 % on the M5 (RFC 0057, run e) and 12.2 to 12.4 % on sds-01 (RFC 0058). That is a quarter
of the 0.5 CPU quota of each micro run.

- **Source:**
  - [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), run e
  - [RFC 0058](../../canon/rfc/0058-central-configuration.md), "Benchmark results (2026-12-11)"
- **Next step:** Record the CPU of each process in an idle benchmark container for 60 s.
- **Done when:** the process that uses the CPU is known, and an RFC records whether it also
  runs on RDS.
- **Estimate:** 3 hours.
  - 1 hour: record the CPU of each process.
  - 2 hours: find the cause, and record it.
