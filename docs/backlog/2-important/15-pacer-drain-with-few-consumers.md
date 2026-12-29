As an operator, I want each value of the pacer to have its class of RFC 0058, so that I know which
values I can change, and how.

The design is decided (2026-12-29). The pacer sleeps until the next time that can give it work. A
confirmation does not assign due work, because design C1 is rejected. So a group with few consumers
still drains due work at about 8 events each second for each free consumer.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "The pace of late work";
  [RFC 0058](../../canon/rfc/0058-central-configuration.md), "What waits"; issue #30
- **Next step:** Give each of these values its class of RFC 0058, by SOP 0016:
  - The round sleep, 10 to 100 ms in `lineage/0204`: a build setting.
  - The run length, `pacer.run_length_seconds`: it stays a runtime setting of the kind `RUN`.
  - The job schedule, `1 second` in `lineage/0143`: a constant, or a runtime setting.
- **Done when:** RFC 0058 has the class of each value and its reason, and each new setting is built.
- **Estimate:**
  - Process time: `make check`: 10 to 15 minutes, 2 runs.
  - AI work: unknown.
