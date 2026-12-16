As the developer of this project, I want `make check-deep` to pass on main, so that the
merge of RFC 0058 and RFC 0059 breaks no portal, chaos or make target test.

Now `make check-deep` did not run on main after the merge of RFC 0058 and RFC 0059.
`make check` and `make check-make-deep` (4 of 4 scenarios) pass on m3 (2026-12-11).
`make check-make-deep` passed 4 of 4 on main on 2026-12-16. An earlier failure of its two
`make up` scenarios in a worktree did not repeat on main.

- **Source:**
  - [RFC 0058](../../canon/rfc/0058-central-configuration.md)
  - [RFC 0059](../../canon/rfc/0059-make-target-tests.md)
- **Next step:** Run `make check-portal` and `make chaos` on main.
- **Done when:** `make check-deep` passes on main, with all 4 scenarios of
  `make check-make-deep`.
- **Estimate:**
  - Process time: about 40 minutes for one run, without fixes. No report records it.
    - `make check-deep`: about 40 minutes (no record), 1 run. It includes `make check`,
      about 10 minutes (RFC 0064).
  - AI work: 30k to 80k tokens: read each failure, and record the result in RFC 0059.

`make check-deep` runs `check`, `check-portal`, `chaos` and `check-make-deep`. It needs a
quiet machine.
