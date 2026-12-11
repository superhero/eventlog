# ADR A10: Expected outcomes are specified in Gherkin

Status: Accepted · 2026-11-18

## Context

The executable tests prove behavior, but they are written for the machine. The developer
must be able to read what the system is expected to do, and check that every expected
outcome is covered, without reading test code. RFC 0010 kept the specifications without
a harness, and some built behavior then had no scenario.

## Decision

- Every built behavior has scenarios in a feature file that state its expected
  outcomes, including rejections and failures.
- A change to behavior changes its scenarios in the same commit.
- Each scenario names the executable test that proves it, or is marked as not yet proven or
  not yet built. A test without a scenario is a gap too.
- Scenarios state outcomes that a person can observe and check, not how the code does it.
- The scenarios are the specification. The executable tests prove it (ADR A05). Until a
  harness runs them, scenarios are never reported as passing. The feature files in
  `tests/sdk/` run with Vitest (RFC 0047).

## Consequences

The feature files are a complete list of what the system is expected to do, and the
developer reviews coverage there, from each scenario to its test and from each test to its
scenario. Writing them follows SOP 0013.
