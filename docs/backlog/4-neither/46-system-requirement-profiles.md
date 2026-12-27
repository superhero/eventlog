As a team that starts a project on this solution, I want a table of resource profiles with the
system requirements, so that I can select a server and an image for my type of load.

Now the handbook has no minimum requirements. RFC 0065 has the capacity on 2, 4 and 6 vCPUs, and
RFC 0068 has the memory of a new connection. The need of the OS, 1 vCPU, and the RAM for a large
history and many connections are not measured. No document tells which Docker images we support.

- **Source:** [RFC 0075](../../canon/rfc/0075-system-requirements.md),
  [RFC 0065](../../canon/rfc/0065-sustainable-capacity.md),
  [issue #11](https://github.com/superhero/eventlog/issues/11)
- **Next step:** Set the method for the need of the OS and of the solution at rest in RFC 0075 (work
  1 and 2).
- **Done when:** the handbook has the table. Each profile has the need of the OS and the need of the
  solution apart, with the reason, the targeted usage, the measured capability with its source, and
  the supported images. The developer accepted the profiles and the images.
- **Estimate:**
  - Process time: unknown. The method of each measurement gives it.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
  - AI work: 200k to 400k tokens.

| Resource | Configured limit  | Expected peak | Observed use |
| -------- | ----------------- | ------------- | ------------ |
| CPU      | 1 to 6 vCPUs      | the profile   | unknown      |
| RAM      | 1 or 4 GiB        | the profile   | unknown      |
| Storage  | none, 50 GiB free | about 10 GB   | unknown      |
| Time     | 3600 s for a run  | unknown       | unknown      |
| I/O      | none              | unknown       | unknown      |

Notes:

- **Same rate rules:** a sustainable rate of a profile needs its own full pilot and its own committed
  values (RFC 0065). A profile compare is not a regression verdict (issue #14).
- **PostgreSQL settings:** the harness has no option for settings tuned to a profile.
- **Cloud and ARM:** the host of the benchmarks is x86. A run on a paid instance needs an approval.
