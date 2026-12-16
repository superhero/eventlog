#!/bin/bash
# A temporary CPU reservation for one benchmark session (issue #15, RFC 0061 M12).
# Install it as the root-owned file /usr/local/sbin/eventlog-reservation (README.md).
#
#   eventlog-reservation acquire SESSION [LEASE_SECONDS]
#   eventlog-reservation renew   SESSION [LEASE_SECONDS]
#   eventlog-reservation release SESSION
#   eventlog-reservation status
#   eventlog-reservation recover
#
# Exit codes: 0 done, 1 wrong use or config, 2 refused, 3 restore failed (new sessions are
# blocked), 5 the lease expired (the runs of the session after the expiry are not valid).
set -euo pipefail

readonly session_pattern='^[a-z0-9][a-z0-9-]{7,63}$'
readonly unit_pattern='^[a-z][a-z0-9_-]{0,63}\.(slice|scope)$'
readonly cpus_pattern='^[0-9]{1,4}(-[0-9]{1,4})?(,[0-9]{1,4}(-[0-9]{1,4})?)*$'

if ((EUID == 0)); then
  PATH=/usr/sbin:/usr/bin:/sbin:/bin
  config=/etc/eventlog-reservation.conf
  state_dir=/run/eventlog-reservation
  persist_root=/etc/systemd/system.control
  sysfs_cpu=/sys/devices/system/cpu
  boot_id_file=/proc/sys/kernel/random/boot_id
  uptime_file=/proc/uptime
  logger_command='logger'
else
  # Only a user who is not root can change these paths (qa/reservation.test.js).
  config=${RESERVATION_CONFIG:-/etc/eventlog-reservation.conf}
  state_dir=${RESERVATION_STATE_DIR:-/run/eventlog-reservation}
  persist_root=${RESERVATION_PERSIST_ROOT:-/etc/systemd/system.control}
  sysfs_cpu=${RESERVATION_SYSFS_CPU:-/sys/devices/system/cpu}
  boot_id_file=${RESERVATION_BOOT_ID:-/proc/sys/kernel/random/boot_id}
  uptime_file=${RESERVATION_UPTIME:-/proc/uptime}
  logger_command=${RESERVATION_LOGGER:-logger}
fi
export PATH
umask 022

state_file=$state_dir/state
marker_file=$state_dir/blocked
expired_file=$state_dir/expired

log() {
  "$logger_command" -t eventlog-reservation -- "$*" 2>/dev/null || true
}

fail() {
  local code=$1
  shift
  log "error: $*"
  printf 'eventlog-reservation: %s\n' "$*" >&2
  exit "$code"
}

usage() {
  fail 1 "usage: eventlog-reservation acquire|renew SESSION [LEASE_SECONDS] | release SESSION | status | recover"
}

# Prints the CPUs of a list as one sorted line with commas. The list can use commas or
# spaces, as systemctl show does. An empty list gives an empty line.
normalize() {
  local list=${1// /,} part first last cpu
  local -a parts cpus=()
  list=${list%,}
  [[ -z $list ]] && { echo; return 0; }
  [[ $list =~ $cpus_pattern ]] || return 1
  IFS=, read -r -a parts <<<"$list"
  for part in "${parts[@]}"; do
    first=$((10#${part%-*}))
    last=$((10#${part#*-}))
    ((first <= last)) || return 1
    for ((cpu = first; cpu <= last; cpu++)); do cpus+=("$cpu"); done
  done
  printf '%s\n' "${cpus[@]}" | sort -n -u | paste -sd, -
}

# Succeeds when each CPU of the first normalized list is in the second.
subset() {
  [[ -z $1 ]] && return 0
  [[ -z $(comm -23 <(tr , '\n' <<<"$1" | sort) <(tr , '\n' <<<"$2" | sort)) ]]
}

disjoint() {
  [[ -z $(comm -12 <(tr , '\n' <<<"$1" | sort) <(tr , '\n' <<<"$2" | sort)) ]]
}

now() {
  local uptime _
  read -r uptime _ <"$uptime_file"
  echo "${uptime%.*}"
}

boot_id() {
  local id
  read -r id <"$boot_id_file"
  echo "$id"
}

show() {
  systemctl show -p "$1" --value "$2"
}

# The normalized CPU list of a property. Fails when systemctl fails, so that a failed read
# is never taken as an unset value.
cpus_of() {
  local raw
  raw=$(show "$1" "$2") || return 1
  normalize "$raw"
}

# A digest of the persistent drop-ins of a unit. set-property --runtime must not change it.
persist_digest() {
  local dir=$persist_root/$1.d
  if [[ -d $dir ]]; then
    find "$dir" -type f -print0 | sort -z | xargs -0 -r sha256sum | sha256sum | cut -c1-16
  else
    echo none
  fi
}

reserved_unit=
reserved_cpus=
reserved_raw=
host_raw=
host_units=
host_cpus=
lease_default=900
lease_max=3600
declare -a units=()

read_config() {
  local line key value owner mode unit
  [[ -f $config ]] || fail 1 "no config file $config"
  if ((EUID == 0)); then
    read -r owner mode < <(stat -c '%u %a' "$config")
    if [[ $owner != 0 ]] || (((8#$mode & 8#022) != 0)); then
      fail 1 "$config must be owned by root and not writable by others"
    fi
  fi
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    [[ $line =~ ^([A-Z_]+)=(.*)$ ]] || fail 1 "config line is not KEY=value: $line"
    key=${BASH_REMATCH[1]}
    value=${BASH_REMATCH[2]}
    case $key in
      RESERVED_UNIT) reserved_unit=$value ;;
      RESERVED_CPUS) reserved_cpus=$value ;;
      HOST_UNITS) host_units=$value ;;
      HOST_CPUS) host_cpus=$value ;;
      LEASE_SECONDS) lease_default=$value ;;
      MAX_LEASE_SECONDS) lease_max=$value ;;
      *) fail 1 "unknown config key $key" ;;
    esac
  done <"$config"
  [[ $reserved_unit =~ $unit_pattern ]] || fail 1 "RESERVED_UNIT is not a slice or scope name"
  reserved_raw=$reserved_cpus
  host_raw=$host_cpus
  reserved_cpus=$(normalize "$reserved_cpus") || reserved_cpus=''
  [[ -n $reserved_cpus ]] || fail 1 "RESERVED_CPUS is not a CPU list"
  host_cpus=$(normalize "$host_cpus") || host_cpus=''
  [[ -n $host_cpus ]] || fail 1 "HOST_CPUS is not a CPU list"
  [[ $lease_default =~ ^[1-9][0-9]{1,5}$ && $lease_max =~ ^[1-9][0-9]{1,5}$ ]] || fail 1 "LEASE_SECONDS and MAX_LEASE_SECONDS must be numbers with no leading zero"
  ((lease_default >= 60 && lease_default <= lease_max)) || fail 1 "LEASE_SECONDS must be from 60 to MAX_LEASE_SECONDS"
  units=("$reserved_unit")
  for unit in $host_units; do
    [[ $unit =~ $unit_pattern ]] || fail 1 "HOST_UNITS has a name that is not a slice or scope: $unit"
    [[ " ${units[*]} " == *" $unit "* ]] && fail 1 "HOST_UNITS has $unit two times, or it is RESERVED_UNIT"
    units+=("$unit")
  done
  ((${#units[@]} > 1)) || fail 1 "HOST_UNITS is empty"
}

# The reserved CPUs and the host CPUs are online and separate, and no core has threads in
# both sets.
check_topology() {
  local online cpu siblings
  online=$(normalize "$(<"$sysfs_cpu/online")") || fail 1 "cannot read the online CPUs"
  subset "$reserved_cpus" "$online" || fail 1 "a CPU of RESERVED_CPUS is not online"
  subset "$host_cpus" "$online" || fail 1 "a CPU of HOST_CPUS is not online"
  disjoint "$reserved_cpus" "$host_cpus" || fail 1 "RESERVED_CPUS and HOST_CPUS have a CPU in common"
  for cpu in ${reserved_cpus//,/ }; do
    siblings=$(normalize "$(<"$sysfs_cpu/cpu$cpu/topology/thread_siblings_list")") ||
      fail 1 "cannot read the thread siblings of CPU $cpu"
    subset "$siblings" "$reserved_cpus" || fail 1 "CPU $cpu shares a core with a CPU that is not reserved"
  done
}

validate_session() {
  [[ ${1-} =~ $session_pattern ]] || fail 1 "the session ID must match $session_pattern"
}

lease_seconds() {
  local lease=${1:-$lease_default}
  # No leading zero: Bash reads such a number as octal.
  if ! [[ $lease =~ ^[1-9][0-9]{0,5}$ ]] || ((lease < 60 || lease > lease_max)); then
    fail 1 "the lease must be from 60 to $lease_max seconds"
  fi
  echo "$lease"
}

declare -A state=()

write_state() {
  local key
  {
    for key in "${!state[@]}"; do printf '%s=%s\n' "$key" "${state[$key]}"; done
  } >"$state_file.tmp"
  mv -f "$state_file.tmp" "$state_file"
}

# Reads the state file. State or a marker from an earlier boot is removed with no restore:
# the reboot removed the runtime settings. With "keep" (status), nothing is removed.
blocked=false
load_state() {
  local line current marker_boot keep=${1-}
  state=()
  blocked=false
  current=$(boot_id)
  if [[ -f $marker_file ]]; then
    read -r marker_boot <"$marker_file" || true
    if [[ $marker_boot == "$current" ]]; then
      blocked=true
    elif [[ -z $keep ]]; then
      log "removed the marker of an earlier boot"
      rm -f "$marker_file"
    fi
  fi
  [[ -f $state_file ]] || return 0
  while IFS= read -r line; do
    [[ $line =~ ^([a-z_]+(\.[a-z][a-z0-9_.-]*)?)=([0-9a-z,._ -]*)$ ]] || fail 1 "state line is not valid: $line"
    state[${BASH_REMATCH[1]}]=${BASH_REMATCH[3]}
  done <"$state_file"
  if [[ ${state[boot_id]-} != "$current" ]]; then
    [[ -z $keep ]] && log "removed the state of session ${state[session]-unknown} from an earlier boot, with no restore"
    [[ -z $keep ]] && rm -f "$state_file"
    state=()
  fi
}

lock() {
  mkdir -p "$state_dir"
  chmod 0755 "$state_dir"
  exec 9>"$state_dir/lock"
  flock -w 30 9 || fail 2 "another call holds the lock"
}

# Sets each saved value again, in the reverse order. Each unit is tried also after a
# failure. A value that is not the saved value and not the value of the reservation is a
# change by an administrator: it stays, and the restore fails.
restore() {
  local -a order failed=()
  local i unit saved target effective current
  read -r -a order <<<"${state[units]}"
  state[phase]=restoring
  write_state
  for ((i = ${#order[@]} - 1; i >= 0; i--)); do
    unit=${order[i]}
    saved=${state[saved.$unit.allowed]-}
    target=$(normalize "$saved") || target=unknown
    current=$(cpus_of AllowedCPUs "$unit") || { failed+=("$unit: cannot read AllowedCPUs"); continue; }
    if [[ $current != "$target" ]]; then
      if [[ $current != "${state[set.$unit]-}" ]]; then
        failed+=("$unit: AllowedCPUs is $current, not $target and not ${state[set.$unit]-}; an administrator changed it")
        continue
      fi
      if ! systemctl set-property --runtime "$unit" "AllowedCPUs=$saved"; then
        failed+=("$unit: set-property failed")
        continue
      fi
      current=$(cpus_of AllowedCPUs "$unit") || { failed+=("$unit: cannot read AllowedCPUs after the restore"); continue; }
      [[ $current == "$target" ]] || { failed+=("$unit: AllowedCPUs is $current after the restore, not $target"); continue; }
    fi
    effective=$(cpus_of EffectiveCPUs "$unit") || { failed+=("$unit: cannot read EffectiveCPUs"); continue; }
    if [[ -n ${state[saved.$unit.effective]-} && -n $effective && $effective != "${state[saved.$unit.effective]}" ]]; then
      failed+=("$unit: EffectiveCPUs is $effective, not ${state[saved.$unit.effective]}")
    fi
    [[ $(persist_digest "$unit") == "${state[saved.$unit.persist]-}" ]] || failed+=("$unit: a persistent drop-in changed")
  done
  if ((${#failed[@]})); then
    printf '%s\n%s\n' "$(boot_id)" "${failed[*]}" >"$marker_file"
    log "restore of session ${state[session]} failed: ${failed[*]}"
    printf 'eventlog-reservation: %s\n' "${failed[@]}" >&2
    return 1
  fi
  rm -f "$state_file" "$marker_file"
  log "restored the units of session ${state[session]}"
}

restore_or_block() {
  restore || fail 3 "the restore failed; new sessions are blocked until recover succeeds (see README.md)"
}

# Restores a reservation with an expired lease and records the session as expired.
expire_if_due() {
  [[ ${state[phase]-} == active ]] || return 0
  local expires=${state[expires]}
  (($(now) >= expires)) || return 0
  log "the lease of session ${state[session]} expired"
  printf '%s\n' "${state[session]}" >>"$expired_file"
  restore_or_block
  state=()
}

apply_one() {
  local unit=$1 raw=$2 want=$3 allowed effective
  systemctl set-property --runtime "$unit" "AllowedCPUs=$raw" || return 1
  allowed=$(cpus_of AllowedCPUs "$unit") && [[ $allowed == "$want" ]] || return 1
  effective=$(cpus_of EffectiveCPUs "$unit") || return 1
  [[ -z $effective || $effective == "$want" ]] || return 1
  [[ $(persist_digest "$unit") == "${state[saved.$unit.persist]}" ]]
}

acquire() {
  local session=$1 lease unit cpus value raw
  validate_session "$session"
  read_config
  lease=$(lease_seconds "${2-}")
  check_topology
  lock
  load_state
  expire_if_due
  "$blocked" && fail 2 "new sessions are blocked: an earlier restore failed (see $marker_file)"
  if [[ -n ${state[session]-} ]]; then
    [[ ${state[session]} == "$session" ]] && fail 2 "session $session holds the reservation already; use renew"
    fail 2 "session ${state[session]} holds the reservation"
  fi
  state=([session]=$session [boot_id]=$(boot_id) [phase]=applying [lease]=$lease [expires]=$(($(now) + lease)) [units]="${units[*]}")
  for unit in "${units[@]}"; do
    # The value as systemctl gives it, with commas. The restore sets it again as it was.
    value=$(show AllowedCPUs "$unit") || fail 1 "cannot read AllowedCPUs of $unit"
    value=${value// /,}
    normalize "$value" >/dev/null || fail 1 "cannot read AllowedCPUs of $unit"
    state[saved.$unit.allowed]=$value
    state[saved.$unit.effective]=$(cpus_of EffectiveCPUs "$unit") || fail 1 "cannot read EffectiveCPUs of $unit"
    state[saved.$unit.persist]=$(persist_digest "$unit")
    cpus=$host_cpus
    [[ $unit == "$reserved_unit" ]] && cpus=$reserved_cpus
    state[set.$unit]=$cpus
  done
  write_state
  for unit in "${units[@]}"; do
    raw=$host_raw
    [[ $unit == "$reserved_unit" ]] && raw=$reserved_raw
    if ! apply_one "$unit" "$raw" "${state[set.$unit]}"; then
      log "acquire of session $session failed at $unit; restoring"
      restore_or_block
      fail 2 "the acquire failed at $unit; the earlier values are restored"
    fi
  done
  state[phase]=active
  write_state
  log "session $session acquired $reserved_unit on $reserved_raw for $lease s"
  echo "acquired $reserved_unit on $reserved_raw for session $session, lease $lease s"
}

# Loads the state of a session that holds an active reservation, or stops with the reason.
own() {
  local session=$1
  lock
  load_state
  expire_if_due
  # An expired session is reported also when another session holds the reservation now.
  if [[ ${state[session]-} != "$session" && -f $expired_file ]] && grep -qxF "$session" "$expired_file"; then
    grep -vxF "$session" "$expired_file" >"$expired_file.tmp" || true
    mv -f "$expired_file.tmp" "$expired_file"
    fail 5 "the lease of session $session expired; its runs after the expiry are not valid"
  fi
  [[ -n ${state[session]-} ]] || fail 2 "session $session holds no reservation"
  [[ ${state[session]} == "$session" ]] || fail 2 "session ${state[session]} holds the reservation, not $session"
  [[ ${state[phase]} == active ]] || fail 2 "the reservation is in phase ${state[phase]}; run recover"
}

renew() {
  local session=$1 lease
  validate_session "$session"
  read_config
  lease=$(lease_seconds "${2-}")
  own "$session"
  state[expires]=$(($(now) + lease))
  write_state
  echo "renewed session $session, lease $lease s"
}

release() {
  local session=$1
  validate_session "$session"
  own "$session"
  restore_or_block
  log "session $session released"
  echo "released session $session"
}

# For the timer and the operator: restores an expired lease or an interrupted acquire or
# restore. Also tries the restore again while new sessions are blocked.
recover() {
  lock
  load_state
  if [[ -z ${state[session]-} ]]; then
    "$blocked" && fail 3 "blocked with no saved values: correct the units by hand, then remove $marker_file"
    return 0
  fi
  if [[ ${state[phase]} == active ]] && ! "$blocked"; then
    expire_if_due
    return 0
  fi
  log "recover restores session ${state[session]} from phase ${state[phase]}"
  restore_or_block
  echo "recovered session ${state[session]}"
}

status() {
  local unit remaining
  read_config
  load_state keep
  if "$blocked"; then
    echo "state: blocked"
    sed 1d "$marker_file"
  elif [[ -n ${state[session]-} ]]; then
    echo "state: reserved"
  else
    echo "state: free"
  fi
  if [[ -n ${state[session]-} ]]; then
    remaining=$((state[expires] - $(now)))
    echo "session: ${state[session]}"
    echo "phase: ${state[phase]}"
    echo "lease remaining: $((remaining < 0 ? 0 : remaining)) s"
  fi
  if [[ -s $expired_file ]]; then echo "expired: $(paste -sd' ' "$expired_file")"; fi
  for unit in "${units[@]}"; do
    echo "$unit: AllowedCPUs=$(show AllowedCPUs "$unit") EffectiveCPUs=$(show EffectiveCPUs "$unit")"
  done
}

command=${1-}
case $command in
  acquire | renew)
    (($# >= 2 && $# <= 3)) || usage
    "$command" "$2" "${3-}"
    ;;
  release)
    (($# == 2)) || usage
    release "$2"
    ;;
  status | recover)
    (($# == 1)) || usage
    "$command"
    ;;
  *) usage ;;
esac
