As the developer of this project, I want to know why the queue plans of RFC 0073 use more CPU in a
steady hold, so that the fix of the scans does not hide a smaller cost.

At 284/s, the second hold of the code before RFC 0073 used 3,094 µs of CPU for each event. The
holds of the code with it used 3,338 to 3,353 µs, 8 % more. The controls at 101/s are equal, and the
closed loop found at most 1.2 % more. The old side has one such hold, so the difference is not
confirmed.

- **Source:** [RFC 0065](../../canon/rfc/0065-sustainable-capacity.md), "Test of the cause of the
  early stall", [issue #27](https://github.com/superhero/eventlog/issues/27)
- **Next step:** After the consumer limits (RFC 0069), compare the plans of the queue statements of
  the two sides after an analyze of a queue with rows. Then repeat the hold, two times for each side.
- **Done when:** RFC 0073 records the cause, or records that a repeat does not show the difference.
- **Estimate:**
  - Process time: about 50 minutes on sds-01.
  - AI work: 50k to 150k tokens.

| Resource | Configured limit                             | Expected peak                             | Observed use |
| -------- | -------------------------------------------- | ----------------------------------------- | ------------ |
| CPU      | Database `4,12`, no quota. Generator `5,13`. | Database 1 of 2 CPUs. Generator 0.05 CPU. | unknown      |
| RAM      | Database 1 GiB, no swap. Runner 2 GiB.       | Database 1 GiB. Runner below 1 GiB.       | unknown      |
| Storage  | none                                         | about 530 MB for each side                | unknown      |
| Time     | 60 minutes for each run                      | 25 minutes for each run                   | unknown      |
| I/O      | none                                         | one flush for each commit at the least    | unknown      |
