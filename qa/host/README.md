# CPU reservation service

A temporary CPU reservation for one benchmark session (issue #15, RFC 0061 M10 and M12).
It replaces the manual `sudo` lines of RFC 0061, "Host commands".

> [!WARNING]
> No command in this file ran on a host. Only the stub test `qa/reservation.test.js` ran.
> The install is a root change: do it only with the approval of the developer.

## Files

| File                                  | Installed as                                              |
| ------------------------------------- | --------------------------------------------------------- |
| `eventlog-reservation.sh`             | `/usr/local/sbin/eventlog-reservation`, root, 0755        |
| `eventlog-reservation.conf.example`   | `/etc/eventlog-reservation.conf`, root, 0644              |
| `eventlog-reservation-expire.service` | `/etc/systemd/system/eventlog-reservation-expire.service` |
| `eventlog-reservation-expire.timer`   | `/etc/systemd/system/eventlog-reservation-expire.timer`   |
| `eventlog-reservation.sudoers`        | `/etc/sudoers.d/eventlog-reservation`, root, 0440         |

## How it works

- **`acquire SESSION [LEASE]`:** checks the config and the topology, saves `AllowedCPUs`,
  `EffectiveCPUs` and a digest of the persistent drop-ins of each unit, then sets each unit
  with `systemctl set-property --runtime`. If a step fails, it restores the units.
- **`renew SESSION [LEASE]`:** extends the lease. The adapter renews before the lease ends.
- **`release SESSION`:** sets each saved value again, also an empty (unset) value, and
  verifies it. It never calls `systemctl revert`.
- **`status`:** shows the state, the session, the lease and the units.
- **`recover`:** restores an expired lease, an interrupted acquire or an interrupted
  restore. The timer runs it each 30 seconds. It never makes a reservation.

Rules of the entry point:

- A session ID matches `^[a-z0-9][a-z0-9-]{7,63}$`, for example a UUID.
- One session at a time. An acquire of a second session, a release or renew by a session
  that does not hold the reservation, and a second acquire of the same session are
  refused.
- `flock` on `/run/eventlog-reservation/lock` serializes the calls.
- The state is in `/run/eventlog-reservation/`, so a reboot removes it together with the
  runtime settings. The state has the boot ID: state from an earlier boot is removed with
  no restore.
- A failed restore writes `/run/eventlog-reservation/blocked`. Then each acquire is
  refused until `recover` succeeds.
- A value that is not the saved value and not the value of the reservation is a change by
  an administrator. The restore keeps it, and fails.
- After an expiry, `renew` or `release` of the session exits with 5, one time: the runs of
  the session after the expiry are not valid.
- As root, the paths and `PATH` are fixed. The environment variables of the test apply only
  to a user who is not root.

| Exit code | Meaning                                                     |
| --------- | ----------------------------------------------------------- |
| 0         | Done.                                                       |
| 1         | Wrong use or config.                                        |
| 2         | Refused: another session, no session, blocked, or locked.   |
| 3         | The restore failed. New sessions are blocked.               |
| 5         | The lease expired. The runs after the expiry are not valid. |

## Install

Do these steps as root, with no benchmark container on the host
(`docker ps --filter label=eventlog.qa.run` is empty).

1. Write the config from the example. Set the CPUs from `lscpu -e` and from
   `/sys/devices/system/cpu/cpu*/topology/thread_siblings_list` of the host.
2. Install the files:

   ```sh
   install -o root -g root -m 0755 qa/host/eventlog-reservation.sh /usr/local/sbin/eventlog-reservation
   install -o root -g root -m 0644 my-config /etc/eventlog-reservation.conf
   install -o root -g root -m 0644 qa/host/eventlog-reservation-expire.service qa/host/eventlog-reservation-expire.timer /etc/systemd/system/
   ```

3. Check the sudoers file, then install it:

   ```sh
   visudo -cf qa/host/eventlog-reservation.sudoers
   install -o root -g root -m 0440 qa/host/eventlog-reservation.sudoers /etc/sudoers.d/eventlog-reservation
   visudo -c
   ```

4. Add the benchmark user to the group: `groupadd -f eventlog-bench`, then
   `usermod -aG eventlog-bench <user>`.
5. Start the timer: `systemctl daemon-reload`, then
   `systemctl enable --now eventlog-reservation-expire.timer`.
6. As the benchmark user, `sudo -n eventlog-reservation status` shows `state: free`.

## Use in a session

1. Before the first benchmark container: `sudo -n eventlog-reservation acquire <session>`.
2. Do the read-back and the container checks of RFC 0061, "Host commands", steps 2 to 4.
3. During the session: `sudo -n eventlog-reservation renew <session>` before the lease ends,
   for example each 5 minutes with a lease of 900 s.
4. After the cleanup of the last container: `sudo -n eventlog-reservation release <session>`.
5. Exit code 5: the lease expired. Mark the runs of the session after the expiry as not
   valid.

## Recovery

- **The adapter stopped, or SSH closed:** do nothing. The timer restores the units within
  the lease and 35 seconds (30 s and an accuracy of 5 s). `journalctl -t eventlog-reservation`
  shows the restore.
- **Exit code 3, or `status` shows `blocked`:** read the reason in `status`. Correct the
  cause, then run `sudo eventlog-reservation recover`. It tries each saved value again.
- **An administrator changed a unit during the session:** the restore keeps the change and
  blocks. Set the unit to the correct value by hand with `systemctl set-property --runtime`,
  then run `recover`.
- **Blocked with no saved values:** set the units by hand, then remove
  `/run/eventlog-reservation/blocked`.
- **`recover` fails each time**, for example when `EffectiveCPUs` does not come back or a
  CPU went offline: set the units by hand to the `saved.*` values in the file
  `/run/eventlog-reservation/state`, then remove `state` and `blocked` there. A reboot also
  removes the runtime settings.
- **Reboot:** the reboot removes the runtime settings, the state and the marker. No
  reservation starts at boot.

## Operator override

- To end a session now: `sudo eventlog-reservation release <session>`. Read the session in
  `status`.
- To stop the service for a time: `systemctl stop eventlog-reservation-expire.timer`. A lease
  then does not expire.

## Uninstall

1. Release each session, and make sure that `status` shows `state: free`.
2. `systemctl disable --now eventlog-reservation-expire.timer`.
3. Remove the five installed files, then `systemctl daemon-reload`.
