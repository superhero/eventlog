As the developer of a consumer, I want a guide that shows how to record each attempt and
its result, so that a second attempt can report "outcome unknown" and not run the side
effect again.

Now SOP 0010 and handbook chapter 5 tell a consumer to record each attempt in its own
service (E1). No guide shows it. The developer rejected E2, the checkpoint event of the
system (RFC 0057, question 5).

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), question 5
- **Next step:** Write the guide.
- **Done when:** a guide shows:
  - the record of an attempt before the action, and of the result after it, as ordinary
    application events;
  - how to select the recovery mode;
  - how to reconcile an unknown outcome, with no unsafe repetition.
- **Estimate:** 2 hours.
