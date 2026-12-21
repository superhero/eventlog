# SOP 0021: Writing a pgTAP test or an integration probe

Serves: ADR A05, A10

## Intent

A test fails only for a real fault, on a busy machine too. SOP 0013 gives the feature file.
This SOP gives the test code: pgTAP tests (`tests/pgtap/*.sql`) and integration probes
(`qa/*.js`). RFC 0066 gives the review behind it.

## Steps

1. **Pick the layer.** Use pgTAP for all that one transaction shows. Use a probe only for
   commits, locks between connections, jobs, closed connections and notifications to a client.
2. **Separate the policy from the time.** Give the clock as a parameter, and put a calculation
   in a pure function that pgTAP calls. A procedure that commits cannot run in pgTAP: prove
   its calls from `prosrc`.
3. **Observe each occurrence directly.** Do not calculate a count from an elapsed time or from
   samples.

   | Means                                      | It shows                                | Limits                                                     |
   | ------------------------------------------ | --------------------------------------- | ---------------------------------------------------------- |
   | A sequence in a QA trigger                 | each call that reaches the trigger      | counts over a rollback, gives no time, counts all sessions |
   | A message of the routine (`RAISE DEBUG`)   | each occurrence, with server times      | only the session that sets `client_min_messages`           |
   | Rows, events and `NOTIFY`                  | committed work                          | a rollback removes them                                    |
   | A poll of `pg_locks` or `pg_stat_activity` | a state that stays, such as a held lock | it misses a short state                                    |

4. **Synchronize on a state, not on a sleep.** Wait until a row, a lock or a message exists.
   A limit on a wait only stops a hang. A session in an open transaction reads
   `pg_stat_activity` once, and sees that copy until the transaction ends. Thus poll
   `pg_locks`, or poll `pg_stat_activity` from a session with no open transaction.
5. **Prove silence with a barrier.** After the window, commit a later notification on the
   same channel, wait for it, then compare the full list. PostgreSQL delivers the
   notifications of different transactions in commit order.
6. **Assert what the behavior guarantees.** A pause gives a lower bound, on the server clock.
   Elapsed time does not count attempts.
7. **Use a timing assertion only when the time is the outcome**, for example a count in a
   window or an upper bound. Write the margin and its calculation in a comment, print the
   measured values, and prove the probe with step 9.
8. **Print the values that the test saw** in each failure message.
9. **Prove a timing probe 10 times in a row under load** of 3 times the CPUs:
   `make check-integration ONLY=<probe>`. Start CPU load generators until the 1-minute load
   is high enough, and stop only your own processes after the runs:

   ```sh
   timeout 2h yes > /dev/null &   # one generator; repeat as necessary
   cut -d' ' -f1-3 /proc/loadavg   # before each run
   ```

   Record the load at the start of each run, and the margins, in the RFC.
10. **Tag the scenario** (SOP 0013), with `@partial` when the test proves only some steps.
    Then follow SOP 0005.
