As the developer, I want to review the GitHub issue intake that RFC 0063 set up, so that
new issues start with the right type, as drafts until the developer gives `review`.

The setup is live and issue #1 is closed as accepted, but the developer did not review the
setup yet.

- **Source:** [RFC 0063](../../canon/rfc/0063-github-issue-intake.md),
  [SOP 0018](../../canon/sop/0018-handling-a-github-issue.md),
  [issue #1](https://github.com/superhero/eventlog/issues/1),
  [issue #19](https://github.com/superhero/eventlog/issues/19) (consolidates #20),
  [SOP 0020](../../canon/sop/0020-doing-decided-backlog-work.md)
- **Next step:** The developer reviews the 8 types, the 4 decision labels and the 8 issue
  forms, the RFC sections Practice, Decisions and "Decided backlog work", and SOP 0020.
- **Done when:** RFC 0063, SOP 0018, SOP 0020 and the GitHub setup agree with the review.
  Each change has a comment on issue #1 or issue #19. A loop cycle passes a test, recorded
  in RFC 0063: it skips a draft issue with no label, and it does not take a claimed issue
  again.
- **Estimate:**
  - Process time: none. The review runs no command.
  - AI work: 30k to 80k tokens: change what the review finds, and comment on the issues.
    The review by the developer takes about 1 hour (no record).

Notes:

- The types belong to the account, so all repositories of the account show them.
- Changes to the types need the `user` scope on the `gh` token. The token has it since
  2026-12-14.
