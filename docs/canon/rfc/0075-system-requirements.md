# RFC 0075: System requirements and resource profiles

2026-12-27 · Developer and Claude Code · Outcome: open. The direction is decided: a table of
resource profiles, with the need of the OS apart from the need of the solution. The values and the
supported images are proposals. The work waits: the developer gave it no priority now (2026-12-27)

## Job

The developer, 2026-12-27: the solution is a foundation for many projects, with different use and
different resources, so there is no size of "the" real deployment. Thus this RFC replaces the
condition "when the size of a real deployment is known" of RFC 0065. The work must give:

1. a table of profiles with the system requirements;
2. in each profile, the need of the OS and the need of the solution apart, and why;
3. the Docker images that we support, because the image decides a part of the need;
4. for each profile, the targeted usage and the measured capability of the solution.

## Terms

- **Solution:** the PostgreSQL server with the system in it: the shared memory, the server processes
  with plv8, the background workers, the log and its projections, and the WAL.
- **Image:** the user space around the solution: the base distribution, its libraries and the
  PostgreSQL packages. It uses disk, and almost no RAM or CPU when it runs.
- **OS:** the host below the container: the kernel, the system services and the container runtime.
  A container has no OS of its own, so its limit covers only the solution.
- **vCPU:** the unit of a cloud provider. On most x86 instances it is one thread of a core, on AWS
  Graviton one core. Give the topology with each capability.

| Deployment         | Who gives the need of the OS                                             |
| ------------------ | ------------------------------------------------------------------------ |
| Container on a VM  | The profile: VM = OS + solution                                          |
| Container platform | The platform. The limit of the container = the solution                  |
| Amazon RDS         | A part of the instance memory, which AWS decides. Not measured (ADR A02) |

## What is known

**CPU** (RFC 0065, "Results of the pilot matrix", small events, a complete lifecycle, sds-01):

| vCPUs | Topology           | Maximum, closed loop | Held at half load, finalization p99 |
| ----- | ------------------ | -------------------- | ----------------------------------- |
| 1     | one thread         | not measured         | not measured                        |
| 2     | 1 core, 2 threads  | 476/s                | 238/s, 14.6 ms                      |
| 2     | 2 cores, 1 thread  | 589/s                | 294/s, 13.5 ms                      |
| 4     | 2 cores, 2 threads | 827/s                | 413/s, 11.9 ms                      |
| 6     | 3 cores, 2 threads | 1,090/s              | 545/s, 12.5 ms                      |

- **Checked for longer holds, only for 1 core with 2 threads and 1 GiB:** 284/s with a p99 of 62 ms,
  and 344/s with 477 ms. At 405/s the consumers fall behind (RFC 0065, "Result of the measured
  sweep").
- The database had these CPUs alone, and the load generator had its own core. A cloud vCPU can be
  slower.
- One connection uses one CPU at a time. More vCPUs help only when connections work at the same time.
  One busy group got no gain from them.

**RAM:**

- With small data, 1 and 4 GiB give the same rate (RFC 0065).
- The publication with 10,000,000 rows is equally fit with 1 and 4 GiB. A build of a large projection
  is 26 to 29 % faster with 4 GiB (RFC 0071).
- A connection that wrote one event uses about 5 MiB (RFC 0068). It grows with use, and
  `plv8.memory_limit` (256 MB) stops only the JavaScript memory.
- No run has the need of the OS, or the RAM for a number of connections in long use.

**Storage:** the benchmark databases with 10,000,000 rows have 6.2 to 6.8 GB, thus about 0.7 GB for
each million small events, without the WAL and the backups. Larger bodies need more.

## Supported images

Now there is one image, `eventlog-postgres`, from `postgres:18.6-bookworm`, with plv8 3.2.4 and pg_cron
1.6.7 (the versions of RDS). It has 660 MB, and its base has 630 MB.

| Candidate             | Now                                                 | Proposal                             |
| --------------------- | --------------------------------------------------- | ------------------------------------ |
| Debian bookworm amd64 | Built and tested                                    | Supported                            |
| Debian bookworm arm64 | The `Dockerfile` has the argument; no build or test | Candidate: whole cores for each vCPU |
| Debian trixie         | The V8 build of plv8 3.2.4 fails with GCC 14        | Not now. Again with plv8 3.2.5       |
| Alpine (musl)         | Not examined                                        | Not now: another C library to test   |

An image is supported when `make check` passes on it, and a profile names it. A smaller base saves disk
and patches, not RAM. That is an expectation, and the work measures it.

## Profiles (proposal)

The columns that have no source stay "not measured" until a run gives them.

| Profile  | Targeted usage                                    | Solution      | OS           | Measured capability                                   |
| -------- | ------------------------------------------------- | ------------- | ------------ | ----------------------------------------------------- |
| `dev`    | Development, a demonstration, a few events/s      | 1 vCPU, 1 GiB | not measured | not measured                                          |
| `small`  | One project, few groups, up to about 200 events/s | 2 vCPU, 1 GiB | not measured | 344/s held (1 core, 2 threads)                        |
| `medium` | Many groups at the same time, up to about 400/s   | 4 vCPU, 4 GiB | not measured | 413/s held (2 cores, 2 threads)                       |
| `large`  | Many groups, a large history, many connections    | 6 vCPU, 4 GiB | not measured | 545/s held (3 cores, 2 threads), only with small data |

- **Why half of the maximum:** above the maximum, the finalizations fall to about 0.6 of it
  (RFC 0065), so a profile needs headroom.
- **Why the RAM of `medium` and `large`:** the build of large projections, and more connections. The
  measured rates do not need it.
- Storage is not a part of a profile. It follows from the number of events.

## Work

1. **Need of the OS:** the RAM, CPU and disk of an idle host with the container runtime, before and
   after the start of the container.
2. **Need of the solution at rest:** the RAM and the CPU of the container with no load. The background
   jobs run also then.
3. **RAM for connections and history:** the memory for a number of connections in use, and the reads
   of a history larger than the RAM.
4. **1 vCPU:** the closed loop and the hold at half load on one thread, with the method of RFC 0065.
5. **Images:** the decision for each candidate, with the size and `make check`.
6. **The table** in the handbook, chapter 1, with the source of each value and the reason for it.

Each measurement gets its method and its limits in this RFC before its run. A run on a cloud instance
waits for the approval of a paid resource.

## Open for the developer

1. Which images do we support? Proposal: Debian bookworm on amd64 now, and arm64 after a test.
2. Are the four profiles and their targeted usage correct?

## Not verified

- That the results of sds-01 apply to a cloud instance or to an ARM processor.
- The profile-tuned PostgreSQL settings (`shared_buffers`, `max_connections`). A profile needs them.
