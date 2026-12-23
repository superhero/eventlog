As the developer of this project, I want to measure the sustainable capacity of the event log,
so that a capacity claim has a known workload and known criteria.

Now `make bench` runs a closed loop with 1 to 4 writers and windows of 15 s at most. A result
cannot show if the database or the generator was the limit. RFC 0065 defines the four rates,
the open-loop workload and the steady-state criteria, but no criterion has a value.

- **Source:** [RFC 0065](../../canon/rfc/0065-sustainable-capacity.md),
  [issue #13](https://github.com/superhero/eventlog/issues/13)
- **Blocks:**
  - `cpu-and-ram-profiles`
- **Stopped:** 2026-12-23, cycle 5: the measured run (57 to 70 minutes) cannot finish in the
  limit of the cycle (SOP 0020). The pilot ran again at the new seeds of `be607c8` (RFC 0065,
  "Pilot at the new seeds"): `K` = 405.2/s at 4 writers, `C` = 8. The values are committed
  (step 6), with the recommendation, because the developer did not answer within 30 minutes.
  Continue with step 7: the measured run, `node .agents/qa/swarm.js bench cap21-m1 --only
  lifecycle-independent --writers 8 --rates 284,344,405 --control 101 --profile capacity
  --cache 4-12 --cpuset 4,12 --cgroup-parent bench.slice --runner-cpuset 5,13`, from the commit
  of step 6 or later.
- **Next step:** Continue with the first step of "Order" (in the notes) that has no commit. The
  method is in RFC 0065, "Parallel runs".
- **Done when:** each criterion has a value that is committed before the first measured run,
  and one report gives the four rates and a lower bound or the limit of the run.
- **Estimate:**
  - Process time: about 3.5 hours, serial and elapsed, in 4 cycles. Other runs use the host at
    the same time, so no runtime is a reference for a run alone.
    - `make check`: about 11 minutes (RFC 0064, issue #27), 4 runs. `make format` and
      `make lint`: about 4 minutes together, 4 runs.
    - Smoke: about 5 minutes. Pilot: 3 adapter runs, about 56 minutes. Estimates with no
      record.
    - Measured run: about 57 minutes, 70 with one rerun (holds of 12 minutes, controls below
      1 minute).
    - Image build for a commit: unknown, 2 builds.
  - AI work: 1.0M to 1.6M tokens, at most 500k in each cycle.

| Resource | Configured limit                                 | Expected peak                                     | Observed use |
| -------- | ------------------------------------------------ | ------------------------------------------------- | ------------ |
| CPU      | Database `4,12`, no quota. Generator `5,13`.     | Database 2 logical CPUs. Generator below 0.5 CPU. | unknown      |
| RAM      | Database 1 GiB, no swap. Runner 2 GiB.           | Database 1 GiB. Runner below 1 GiB.               | unknown      |
| Storage  | none                                             | unknown; the pilot gives the bytes for each event | unknown      |
| Time     | 7200 s for each run; adapter timeout 125 minutes | 70 minutes                                        | unknown      |
| I/O      | none                                             | unknown; one flush for each commit at the least   | unknown      |

Notes:

- Keep the closed loop for the cost of each operation. With more than 4 writers, give each
  writer its own aggregate, because the four fixed aggregates add contention.
- Measure the headroom of the generator, and use more generator processes if it is the limit.
- The CPU and RAM sizes come from the reserved-CPU reference (question M8 of RFC 0061).
- Order:
  1. The rules of RFC 0065.
  2. The pure module `qa/capacity-open.js` and its tests.
  3. The environment: the CPU list of the generator, S1, S3 and S4, and the refusal of a cache
     volume in use (`qa/environment.js`, `qa/database-container.js`).
  4. The options and the make variables `RATES`, `HOLD`, `WARM`, `CONTROL` and `QUEUE`, the
     two independent workloads (closed loop, up to 16 writers), and the criteria with no value.
     Then the open-loop runner in `qa/capacity.js`: one hold for each step of `sweep`, the S1
     to S4 intervals, the S2 controls, the four rates, and the report with `kind: 'open'`. Then
     `--runner-cpuset` in the local adapter, and the smoke.
  5. The pilot, and its record with the proposed values.
  6. The values, committed before the measured run.
  7. The measured run and its record.
- The runs wait until `4,12` and `5,13` are free and the adapter can start a parallel run.
- Do not change `aggregates`, `seedTemplate` or `qa/aggregate-partitions.js`: the seed hash
  must stay the same.
