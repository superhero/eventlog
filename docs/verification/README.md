# Verification plan

The open checks of the `qa/{foo}/lvl_{n}` branches (SOP 0022). The lowest level comes first, and the
oldest row in a level. Remove a row when its check passed, or when it can no longer change what we do.

| Level | Change               | Since      | Question                                                                       | Command                                                                                                       | Pass                      |
| ----- | -------------------- | ---------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 3     | `event-driven-pacer` | 2026-12-28 | Is the drain with design C1 also shorter with 100 consumers, on reserved CPUs? | `make bench-micro STEP=due-drain-pacer CELLS=1000x1,10000x10,10000x100`, on the release before C1 and with C1 | No cell is slower with C1 |
