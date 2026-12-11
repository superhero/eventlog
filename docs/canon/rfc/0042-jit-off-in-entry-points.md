# RFC 0042: JIT off in the entry points

2026-11-29 · Claude Code · Outcome: accepted, built, measured

Follows the capacity run of 2026-11-28 (RFC 0033 record).

## Problem

- The history workloads at 10,000,000 rows had two modes, with the same code:
  about 800 µs of database CPU for each event, or about 7,000 µs.
- In the slow mode, one query took 5 ms for each call: the closed-connection query in
  `consumer_queues_assign_waiting`. Its plan reads no rows and runs in 0.003 ms.
- After five calls, PL/pgSQL uses a generic plan. One generic plan has a sequential scan of
  `consumer_queues` that never runs, estimated at 242,878. That is above `jit_above_cost`
  (100,000), so PostgreSQL compiles the query with JIT on each call: 3–80 ms.
- The other generic plan costs 4,490 and has no JIT. The choice depends on the statistics
  of each copy of the template, so A and B both showed each mode.

| Run              | Workload           | CPU per event   | Query           |
| ---------------- | ------------------ | --------------- | --------------- |
| night A (before) | publish, lifecycle | 7,106, 6,835 µs | 5.5, 4.8 ms     |
| night B (main)   | publish            | 724 µs          | not in top      |
| night B (main)   | lifecycle          | 6,958 µs        | 4.7 ms          |
| diagnosis (main) | lifecycle          | 7,061–7,677 µs  | JIT 3.4–79.7 ms |

## Decision

- Each SECURITY DEFINER routine gets `SET jit = off`, beside its fixed `search_path`.
  Queries inside it, also in triggers and helpers, inherit the setting.
- Short statements never gain from JIT. A caller's session must not change it either
  (ADR C02).
- No query is rewritten for its estimate: the next estimate can cross the limit again.

## Measurement

Limits set before the run (SOP 0006). A/B: A = main, B = this branch, on
`publish-history-10000000` and `lifecycle-history-10000000`.

| Check       | Pass when                                                      |
| ----------- | -------------------------------------------------------------- |
| Slow mode   | Every B cell is below 1,500 µs per event.                      |
| No new cost | B is within 10 % of the fast A cells, or faster.               |
| JIT         | The closed-connection query is not in the top statements of B. |

Result (2026-11-29, `rfc0042-A.json`, `rfc0042-B.json`): all three checks pass. A was in
the slow mode for lifecycle and the fast mode for publish.

| Workload                   | Writers | A µs/event          | B µs/event      | Change          |
| -------------------------- | ------- | ------------------- | --------------- | --------------- |
| publish-history-10000000   | 1, 2, 4 | 794, 993, 1,066     | 745, 997, 1,077 | −6 %, 0 %, +1 % |
| lifecycle-history-10000000 | 1, 2, 4 | 6,863, 7,217, 7,688 | 865, 921, 1,182 | −84 to −87 %    |

Lifecycle commits went from 65–74 to 426–576 per second. The closed-connection query is not
in the top statements of B. No errors in either run.
