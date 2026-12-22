As the developer of this project, I want a part B drain of main with the read of RFC 0062 on
reserved CPUs, so that RFC 0035 has a part B result with the read of RFC 0062.

Now the only part B result is from 2026-12-12 (commit `f33f31a`), before RFC 0062 changed the
read. RFC 0062 measured only the isolated read.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Baseline of
  main"
- **Approval:** the `sudo` lines of the CPU reservation (SOP 0019; RFC 0061, M1), by the
  statement of the developer in the session of 2026-12-22.
- **Next step:** Run the smoke, then the run, of "Baseline of main" in RFC 0035.
- **Done when:** RFC 0035 has the result of a valid run, or the reason that it is not valid.
- **Estimate:**
  - Process time: about 55 minutes, and one run that is unknown.
    - `node .agents/qa/swarm.js images`: unknown, 1 run.
    - Smoke `micro due-drain-pacer --cells 1000x1`: about 10 minutes (estimate), 1 run.
    - Run of four cells: about 45 minutes (B1 of 2026-12-12 used a budget of 50 minutes), 1
      run.
  - AI work: 30k to 60k tokens.

| Resource | Configured limit             | Expected peak  | Observed use |
| -------- | ---------------------------- | -------------- | ------------ |
| CPU      | `4-6`, no quota              | 3 logical CPUs | unknown      |
| RAM      | 1 GiB                        | 1 GiB          | unknown      |
| Storage  | none                         | 1 GiB          | unknown      |
| Time     | 70 minutes (adapter timeout) | 45 minutes     | unknown      |
| I/O      | none                         | unknown        | unknown      |

- One run at a time on sds-01, after the other runs of the session (SOP 0020, "Another run
  uses the host").
