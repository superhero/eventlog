As the developer of this project, I want the reservation service of `qa/host/` installed
and tested on sds-01, so that each benchmark session reserves and restores the CPUs with no
manual `sudo` line.

Now the files and a test with a stub `systemctl` exist (`qa/reservation.test.js`). Nothing
is installed, and no test ran on a real host. The stub cannot show a SIGKILL of the
adapter, a loss of the SSH connection, a reboot, or what systemd does with an empty
`AllowedCPUs=` value.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), M10 and M12;
  `qa/host/README.md`;
  [issue #15](https://github.com/superhero/eventlog/issues/15)
- **Approval:** needed, because the install is a root change on sds-01 and adds a sudoers
  rule.
- **Next step:** The developer reads the files of `qa/host/` and approves the install.
- **Done when:**
  - The files are installed as `qa/host/README.md` tells, and `visudo -cf` accepts the
    sudoers file.
  - On sds-01, with no benchmark container: an acquire and a release restore each unit to
    its value before, also an unset value. The record shows `systemctl show`, the
    `cpuset.cpus.effective` files and `/etc/systemd/system.control/` before and after.
  - A SIGKILL of the caller during a session, and a closed SSH connection, end with a
    restore by the timer within the lease and 30 s.
  - A reboot during a session gives no reservation and no marker after the boot.
  - The adapter acquires, renews and releases a session around its runs.
- **Estimate:**
  - Process time: unknown. No command of this item ran.
    - The install and `visudo -cf`: unknown, 1 run.
    - Each host test: one lease of 60 s and 30 s of the timer, 4 tests.
    - The reboot of sds-01: unknown, 1 run.
  - AI work: 100k to 200k tokens.

Notes:

- The adapter (`.agents/qa/swarm.js`) does not call the entry point yet.
- An expired lease restores the CPUs but does not stop the containers of the session.
  That needs a session label on each benchmark container.
- The SMT check uses only `thread_siblings_list`. It does not check other slices than the
  configured units.
- `make lint` has no Bash check. `shellcheck` is not in `qa/Dockerfile.tools`.
