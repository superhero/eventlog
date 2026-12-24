As the developer of this project, I want the measured comparison of the pacer designs, so
that the developer can select the design of event-driven pacing from evidence.

Now no design except main has a result.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Evidence plan"
- **Blocked by:**
  - `pacer-drain-harness`
  - `continuation-prototype`
  - `timer-prototypes`
- **Next step:** Run each cell of the evidence plan with each design on reserved CPUs.
- **Done when:** RFC 0035 has the results of each cell from valid runs, and the parent item
  has `Next step: The developer decides the design`.
- **Estimate:**
  - Process time: unknown. Main takes 1219 s for each repeat of 10000x1.
  - AI work: 150k to 300k tokens.

| Resource | Configured limit              | Expected peak  | Observed use |
| -------- | ----------------------------- | -------------- | ------------ |
| CPU      | `4-6`, no quota               | 3 logical CPUs | unknown      |
| RAM      | 1 GiB                         | 1 GiB          | unknown      |
| Storage  | none                          | 1 GiB          | unknown      |
| Time     | 125 minutes (adapter timeout) | unknown        | unknown      |
| I/O      | none                          | unknown        | unknown      |

- The runs use the CPU reservation of SOP 0019.
