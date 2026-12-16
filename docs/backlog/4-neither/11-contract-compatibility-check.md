As a writer, I want a minor registration that is not compatible to fail, so that old consumers
do not get events that they cannot read.

Now registration trusts the stated change (ADR D05). A check is possible for Avro, by schema
resolution, and for common JSON Schema keywords. ADR D05 says that a check can come later, for
Avro first.

- **Source:** [RFC 0039](../../canon/rfc/0039-major-minor-versions.md), "Decisions
  (2026-11-25)"; ADR D05
- **Next step:** Ask the developer if the Avro check is necessary now.
- **Done when:** an Avro minor registration that is not compatible fails, with a pgTAP test,
  or ADR D05 records that the check is dropped.
- **Estimate:**
  - Process time: about 30 minutes.
    - `make check`: about 10 minutes (RFC 0064), 3 runs.
  - AI work: 150k to 300k tokens for the check; 10k to 20k tokens to drop it.
