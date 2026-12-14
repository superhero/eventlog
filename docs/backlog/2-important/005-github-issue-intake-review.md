As the developer, I want to review the GitHub issue intake that RFC 0063 set up, so that
new issues start with the right type and label.

The setup is live and issue #1 is closed as accepted, but the developer did not review the
setup yet.

- **Source:** [RFC 0063](../../canon/rfc/0063-github-issue-intake.md),
  [SOP 0018](../../canon/sop/0018-handling-a-github-issue.md),
  [issue #1](https://github.com/superhero/eventlog/issues/1)
- **Next step:** The developer reviews the 8 types, the 4 decision labels and the 8 issue
  forms, and the RFC sections Practice and Decisions.
- **Done when:** RFC 0063, SOP 0018 and the GitHub setup agree with the review. Each change
  has a comment on issue #1.
- **Estimate:** 1 hour.
  - 30 minutes: the developer reviews the types, the labels and the forms on GitHub.
  - 30 minutes: change what the review finds, and comment on issue #1.

Notes:

- The types belong to the account, so all repositories of the account show them.
- Changes to the types need the `user` scope on the `gh` token. The token has it since
  2026-12-14.
