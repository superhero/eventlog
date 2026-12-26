As the developer of this project, I want the read-history cells of the capacity benchmark to
measure the database and not the generator, so that `make bench-compare` gives a verdict for
them.

In the capacity reference `main-2026-12-23` (RFC 0061, "Capacity reference R"), 10 cells have
the flag `generator_limited` in each measurement: `ongoing-read-history-1000000-unfinished-10000`,
`ongoing-read-history-10000000-unfinished-100000`, `unconfirmed-read-history-1000000-stuck-5000`,
`unassigned-read-history-1000000-unfinished-10000` and
`unassigned-read-history-10000000-unfinished-100000`, each with 2 and 4 writers. The generator
had its own pair with no quota and used 0.96 to 1.12 CPU in them: it is one Node.js process,
so it cannot use more than about one CPU. A new reference does not remove the flag. Three of
the cells are in the profile `quick` (the cells of 1,000,000 rows with 4 writers), so each
`make bench-compare` of a quick run before a merge exits 1 with no verdict for them.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "Capacity reference
  R"; [issue #27](https://github.com/superhero/eventlog/issues/27)
- **Started:** 2026-12-26
- **Next step:** Make the new capacity pilot and reference of main on sds-01, after the last planned
  change of the structure, and look for the flag. The generator keeps the values of a list as text
  since 2026-12-26 (RFC 0061, "Generator work of a list read").
- **Done when:**
  - A full run of main has no `generator_limited` flag in the read-history cells, and it is the
    new reference (RFC 0061, R4 and R5).
  - Or RFC 0061 records why the flag stays, and SOP 0006 tells how to read a quick compare
    with these cells.
- **Estimate:**
  - Process time: unknown. A full capacity run takes 43 minutes with the seeds present and
    62 minutes when it builds them (RFC 0061).
  - AI work: 200k to 400k tokens.

| Resource | Configured limit                             | Expected peak                              | Observed use |
| -------- | -------------------------------------------- | ------------------------------------------ | ------------ |
| CPU      | Database `4,12`, no quota. Generator `5,13`. | Database 2 logical CPUs. Generator 2 CPUs. | unknown      |
| RAM      | Database 1 GiB, no swap. Generator 2 GiB.    | Database 1 GiB. Generator below 2 GiB.     | unknown      |
| Storage  | none. The adapter needs 50 GiB free.         | 40 GB for the seeds                        | unknown      |
| Time     | 6300 s for each full run                     | 62 minutes                                 | unknown      |
| I/O      | none                                         | unknown                                    | unknown      |
