# RFC 0060: Markdown lint

2026-12-10 · Developer and Claude Code · Outcome: `markdownlint-cli2` in `make lint` and `make format`

## Job

The documents have many tables. Their columns are not aligned, so the source is hard to read.
The developer wants a linter that keeps the tables aligned. Other Markdown rules are welcome
when they help.

## Candidates

| Candidate              | Fit                                                                                                     | Notes                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `markdownlint-cli2`    | Checks Markdown with about 50 rules. Rule MD060 (`aligned`) checks the tables, and `--fix` aligns them. | MIT. Active, releases each month. 0.24.2 of 2026-11-20. Adds 85 packages to the lock file, all QA only.        |
| `prettier`             | Formats tables well.                                                                                    | Formats only, and has no lint rules. It also changes the lists, the emphasis and the escapes in each document. |
| `remark-lint`          | Checks Markdown with plugins.                                                                           | One package for each rule, so more to keep current.                                                            |
| Own formatter in `qa/` | Small.                                                                                                  | Must handle a pipe in code, an escaped pipe and wide characters. A known tool does this already.               |

## Decision

`markdownlint-cli2`, pinned at 0.24.2, as a QA dependency (SOP 0012):

- `.markdownlint-cli2.jsonc` holds the rules. The default rules apply, and the tables must
  have leading and trailing pipes and aligned columns.
- `make format` and `make format-check` run all formatters. Names after the target select
  some of them, for example `make format md` or `make format-check sql js` (developer).
  `make lint` reports the Markdown findings too.
- `make depend-audit` reports one moderate finding that the new packages bring: `katex`,
  through `micromark-extension-math`. markdownlint reads only the files of this project, and
  renders no math. The other findings were there before. RFC 0025, "Audit (2026-12-21,
  issue #27)", holds the decision.

## First run (2026-12-10)

`make format md` aligned the tables of all documents. The long lines were wrapped by hand. The
words did not change. The lint found 11 rows with an extra cell in RFC 0036, and a joined list
item in RFC 0015. Four default rules are changed, with the reason in `.markdownlint.jsonc`.
