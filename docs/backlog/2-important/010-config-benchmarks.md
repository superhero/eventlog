As the developer of this project, I want the five benchmark steps of RFC 0058 to run, so
that the design of each setting read rests on numbers.

Now the steps `watcher-setting`, `setting-read`, `setting-cache`, `job-interval` and
`setting-retry` are in `qa/microbench.js`, but no step ran. The hot-path values (body
limit, batch limit, write retry) wait for the result of `setting-read` and `setting-retry`.

- **Source:**
  - [RFC 0058](../../canon/rfc/0058-central-configuration.md)
  - [SOP 0006](../../canon/sop/0006-running-a-benchmark.md)
- **Next step:** Run `make bench-micro STEP=watcher-setting` alone on a quiet host.
- **Done when:** RFC 0058 has a valid result of each of the five steps, with the verdict
  against the limit of its row in "Benchmark plan".
- **Estimate:** 4 hours.
  - 1.5 hours: run the five steps, one at a time. One step takes 5 to 15 minutes.
  - 1 hour: run again each step that is not valid (SOP 0006).
  - 1.5 hours: compare the designs with the limits, and record the results in RFC 0058.
- **Blocked by:**
  - segfault-in-validation-bench

The control of each step must stay from 0.98 to 1.02. The overall run
(`make bench PROFILE=capacity`) of the chosen design comes after the five steps.
