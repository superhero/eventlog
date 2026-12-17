As the developer of this project, I want the pacer back-off test to pass on a busy machine, so
that `make check` fails only for a real fault.

Now the test samples `pg_stat_activity` each 5 ms and counts the waits on the advisory lock. On
a loaded machine it saw 7 pauses, not 8, two times (2026-12-11 at load 12, and 2026-12-12). It
passed on the rerun each time.

- **Source:** `qa/pacer.js`, the back-off test ("the pacer tries the group 9 times in 36
  seconds")
- **Next step:** Count the tries from the pacer itself, for example from its warnings or a
  counter, not from samples of `pg_stat_activity`.
- **Done when:** the test counts each try, and passes 10 times in a row under a load of 12.
- **Started:** 2026-12-17 ([issue #21](https://github.com/superhero/eventlog/issues/21))
- **Estimate:**
  - Process time: about 70 minutes, and the loaded runs, which are unknown.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - `make check-integration ONLY=pacer-back-off`: unknown, 1 run unloaded, 10 runs at a
      load of 12.
  - AI work: 150k to 300k tokens.
