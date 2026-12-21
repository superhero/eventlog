# SOP 0012: Adding, removing or reviewing a dependency

Serves: ADR A02, A04, A08

## Intent

Depend on as little as the job allows, but on the best tool for it. Every dependency has a
recorded reason. PostgreSQL extensions follow SOP 0008 instead.

## Adding a dependency

1. **Check what exists.** Can PostgreSQL, Node.js, the browser shims or a current
   dependency do the job well? If yes, stop.
2. **Compare the candidates.** For each, note: fit for the job, maintenance (recent
   releases, open security issues), license, its own dependencies, and size.
3. **Check where it runs.** A runtime package is bundled into plv8:
   - It must not need Node.js APIs without a shim in `src/plv8/`.
   - It must build with `make` (`build.js` rejects Unicode property escapes, which plv8
     cannot parse).
   - It must not need anything that Amazon RDS lacks (ADR A02).
4. **Record the choice** in an RFC: the job, the candidates, and why this one. Add it to the
   inventory in RFC 0025.
5. **Pin the exact version** in `package.json` (no `^` or `~`). Use `dependencies` for
   runtime packages and `devDependencies` for build and QA tools.
6. **Update the lock file:** `make depend-update`.
7. **Audit:** `make depend-audit`. A finding in a runtime package blocks the change.
8. **Validate:** `make depend` to install from the new lock file, then `make check`.
   `make depend-update` changes only the lock file.
9. **Commit** `package.json`, `package-lock.json` and the documents together.

## Removing a dependency

1. **Prove that nothing uses it.** Search `build.js`, `src/plv8/`, `src/sdk/`, `src/config/`,
   `src/portal/`, `qa/`, `tests/`, the `Makefile` and the `scripts` of `package.json` for the
   package name. A bundled package can also be reached through another package: follow
   the `require` calls from each entry point that `build.js` bundles, for example
   `avro-js/etc/browser/avro.js`. A file that a bundled file loads is bundled too.
2. **Remove it** from `package.json`.
3. **Update the lock file:** `make depend-update`. Check that `package-lock.json` no
   longer lists it, unless another package still needs it.
4. **Validate with a clean install:** `make distclean`, `make depend`, then `make check`.
   A plain `make check` can pass with the package still in `node_modules`. If `tests/portal/`
   used the package, also run `make check-portal`. If `tests/chaos/` used it, also run
   `make chaos`.
5. **Record it:** remove it from the inventory in RFC 0025, with the reason.

## Reviewing the dependencies

When a review is due, for example before a release or every few months:

1. Run `make depend-audit`. Record the findings in RFC 0025, with a decision for each:
   update, wait for upstream, or replace.
2. Compare the inventory in RFC 0025 with `package.json`. Each package must still have a
   user and a reason.
3. Update a pinned version with steps 5 to 9 of "Adding a dependency".
4. When you update `pg`, set the pin of `pg-connection-string` to the version that the new
   `pg` resolves. The loader reads `pg.url` with it, as node-postgres does (RFC 0058).
   Otherwise `make lint` fails.
5. When no pin brings the fixed version of a transitive package, and the fixed version is
   in the range that its parent permits, add an exact entry to `overrides` in
   `package.json`. Record the reason and the condition to remove the entry in RFC 0025.
   Then do steps 6 to 9 of "Adding a dependency".
