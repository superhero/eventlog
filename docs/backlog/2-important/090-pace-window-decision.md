As an operator, I want the pacer to use the cheaper pace check, so that a paced group
costs as little CPU as possible.

Now audit B1 has no decision. Both runs of `make bench-micro STEP=pace-window` were not
valid at pace 10: the control was 1.063 and 1.025. The host load was 1.6 to 2.3.

- **Source:**
  - [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md)
  - [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Next step:** Run `make bench-micro STEP=pace-window` alone on a host with a load below 1.
- **Done when:** the run is valid at each size, and RFC 0035 records the decision by the
  rule of "Audit B1".
- **Estimate:** 2 hours.
  - 1 hour: run the step. Run it again if it is not valid.
  - 1 hour: apply the decision rule, and record it in RFC 0035 and RFC 0036 (OL2).

At pace 10 the pace row costs about 134 µs, so host noise moves the control out of its
limits.
