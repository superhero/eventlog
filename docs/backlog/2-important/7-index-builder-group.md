As the developer of this project, I want to decide if a client can use the consumer group
`index builder`, so that the code and the handbook state one rule.

Now RFC 0045 records that the developer discusses this later. RFC 0057 review R2 then
reserved the group for the system: a registration refuses its name with SQLSTATE 42501.
No RFC records an open question about the queue order of the builder.

- **Source:**
  - [RFC 0031](../../canon/rfc/0031-indexes-on-populated-tables.md)
  - [RFC 0045](../../canon/rfc/0045-structure-of-the-documentation.md)
  - [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md)
- **Next step:** Ask the developer if the reserved group is the final rule, and what is
  open about the queue order.
- **Done when:** RFC 0031 records the decision, and the handbook states it.
- **Estimate:** 2 hours.
  - 1 hour: discuss with the developer.
  - 1 hour: record the decision in RFC 0031, and update the handbook.

The builder runs one build at a time, in queue order, because pg_cron never runs two runs
of one job at once (RFC 0031, point 5, CI4).
