# SOP 0007: Adding or changing a make target

Serves: ADR A04

## Intent

One interface for every operation, so people, agents and CI do the same thing the same
way, and `make help` alone is enough to find it. Nobody runs `npm`, `node`, `docker`,
`docker compose` or similar commands directly for project operations; a missing operation
gets a target.

## Steps

1. **Name it.** Use the GNU or BSD name when one exists for the operation. Otherwise use a
   short verb, prefixed by the group it extends (for example `check-…`).
2. **Add aliases** when other conventions name the same operation differently. Aliases
   only depend on the primary target and live in the alias block. A root script, such as
   `./config`, is permitted only if it changes its arguments to make variables and runs one
   target (ADR A04). Put no other logic in it.
3. **Express ordering through prerequisites**, not chained commands.
4. **Keep Node.js commands in package.json** as single scripts the target calls: no `&&`
   chains, no other tools, no script the Makefile does not call.
5. **Document it in `make help`**, the project's manual. Say what it does, when to use it
   and, where it is not obvious, why. Update every use case it affects; use cases are short
   stories that give the situation, the targets in order and the reasoning between them.
   A newcomer must be able to choose the right target without reading the Makefile.
6. **Update callers:** CI, documentation and the specifications only ever show make
   commands.
7. **Test it** (RFC 0059). `make check-make` reads the targets, the variables and the help
   from the `Makefile`. A new target needs its help entry, and a new variable needs a row in
   the table of `tests/make/make.feature` with the text that it gives to its command. A target
   that starts containers also gets a scenario in `tests/make/targets.feature`, with the Docker
   Compose project and the port of the test. Never add a recipe line that `make -n` runs:
   a `+` prefix, `$(MAKE)` or `$(shell ...)`.
8. **Prepare the change** (SOP 0005).
