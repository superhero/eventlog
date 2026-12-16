As the developer of this project, I want `make lint` to check the style of the TypeScript and
Svelte files, so that all code has one layout.

Now `qa/format.js` selects only `.js` files, and `qa/eslint.config.js` has no rule for
TypeScript or Svelte. The compiler runs in strict mode only. The `.ts` and `.svelte` files
have about 9,000 lines.

- **Source:** [RFC 0046](../../canon/rfc/0046-typescript-sdk.md), "Not covered"
- **Next step:** Select a parser for TypeScript and for Svelte (SOP 0012), and add the Allman
  rules of the JavaScript files.
- **Done when:** `make lint` fails on a style defect in a `.ts` or a `.svelte` file, and
  passes on the tree.
- **Estimate:**
  - Process time: about 25 minutes.
    - `make lint`: about 145 s (RFC 0064), 4 runs.
    - `make check`: about 10 minutes (RFC 0064), 1 run.
  - AI work: 100k to 200k tokens, with the format changes of the current files.
