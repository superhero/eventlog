As the developer of this project, I want `make check-deep` to pass on main, so that the
merge of RFC 0058 and RFC 0059 breaks no portal, chaos or make target test.

Now `make check-deep` did not run on main after the merge of RFC 0058 and RFC 0059. Only
`make check` passed. The benchmark scenario of `make check-make-deep` fails on the server
crash in the `validation` step.

- **Source:**
  - [RFC 0058](../../canon/rfc/0058-central-configuration.md)
  - [RFC 0059](../../canon/rfc/0059-make-target-tests.md)
- **Next step:** Run `make check-portal` and `make chaos` on main. They do not need the
  crash fix.
- **Done when:** `make check-deep` passes on main, with all 4 scenarios of
  `make check-make-deep`.
- **Estimate:** 2 hours, without fixes.
  - 1 hour: run `make check-deep`. One run takes about 40 minutes.
  - 1 hour: read each failure, and record the result in RFC 0059.
- **Blocked by:**
  - segfault-in-validation-bench

`make check-deep` runs `check`, `check-portal`, `chaos` and `check-make-deep`. It needs a
quiet machine.
