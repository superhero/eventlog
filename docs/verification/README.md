# Verification plan

The open checks of the `qa/{foo}/lvl_{n}` branches (SOP 0022). The lowest level comes first, and the
oldest row in a level. Remove a row when its check passed, or when it can no longer change what we do.

| Level | Change           | Since      | Question                                                                                                                                                                               | Command                                                                                           | Pass                                                                                        |
| ----- | ---------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 2     | `session-memory` | 2026-12-28 | Release waits: the developer does not accept the growth. Does a session of 1,000,000 events stay below its limit, also with a held client, batches, several groups and a slow handler? | `make bench-micro STEP=plv8-memory SIZES=4000 SESSIONS=consumer`, and the new sessions of round 1 | At most 64 MiB after the warm-up, and at most 4 MiB between the two halves (L1 of RFC 0072) |
