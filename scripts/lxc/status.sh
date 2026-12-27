#!/usr/bin/env bash
set -euo pipefail
in=$(cat)
name=$(jq -r '.config.name' <<<"$in")

# Container gone? Distinguish "genuinely absent" from "lxc query failed for
# another reason" (daemon down, permission error, transient). Only report
# destroyed when lxc confirms the instance does not exist — otherwise a
# transient query failure would mark a live container destroyed, which is
# how the chat claimed "removed" while `lxc ls` still showed it running.
#
# IMPORTANT: `lxc query /1.0/instances/<name>/state` returns a JSON object
# with a "status" field ("Running"/"Stopped"/"Frozen"). It does NOT fail for
# a running container. If it fails, the container is either absent or the
# daemon is unreachable. We confirm absence with `lxc list` before reporting
# destroyed.
if ! info=$(lxc query "/1.0/instances/$name/state" 2>/dev/null); then
  if lxc info "$name" >/dev/null 2>&1; then
    # lxc info succeeds → the instance exists; the state query just failed.
    # Report unknown rather than destroyed so the record is not falsely
    # marked gone.
    echo '{"status":"unknown"}'
    exit 0
  fi
  # lxc info also failed. Confirm the instance is genuinely absent before
  # reporting destroyed — a transient daemon error would otherwise mark a
  # live container destroyed.
  if lxc list --format csv --columns n 2>/dev/null | grep -qx "$name"; then
    echo '{"status":"unknown"}'
    exit 0
  fi
  echo '{"status":"destroyed"}'
  exit 0
fi

# The state query succeeded, so the container exists. If the state JSON has
# no usable "status" field (older LXD, or a partial response), fall back to
# `lxc info` rather than defaulting to "Unknown" — an "Unknown" status is
# what the provisioner's reconcile loop treats as "not running" and can
# leave a live container stuck in a non-ready state.
state_raw=$(jq -r '.status // empty' <<<"$info")
if [ -z "$state_raw" ]; then
  state_raw=$(lxc info "$name" 2>/dev/null | awk -F': *' '/^Status:/ {print $2; exit}')
fi
[ -n "$state_raw" ] || state_raw="Unknown"

# Also expose the container's HTTP baseUrl + wss endpoint so the provisioner
# record can be repaired by discovery/status reconciliation. The host listens
# on port 7777 inside the container (install-aiwb-host.sh default).
AIWB_HOST_PORT="${AIWB_HOST_PORT:-7777}"

# First global IPv4 across all interfaces.
ipv4=$(jq -r '
  (.network // {})
  | to_entries
  | map(.value.addresses // [])
  | flatten
  | map(select(.family == "inet" and .scope == "global"))
  | .[0].address // ""
' <<<"$info")

# The container's own bridge IP is directly reachable — no host-side proxy
# device is used (the old proxy-device publishing path was removed).

case "$state_raw" in
  Running) state="running" ;;
  Stopped) state="stopped" ;;
  Frozen)  state="suspended" ;;
  *)       state="unknown" ;;
esac

# Normalized capability names — the workbench's callService gate checks for
# exec.run / files.* / serve.* / peers.*, not the short scope names. The
# installer's default AIWB_HOST_SCOPES includes serve + workspace-create, so
# advertise serve.* and peers.* alongside exec.run and files.*.
jq -n --arg s "$state" --arg n "$name" --arg ip "$ipv4" --argjson port "$AIWB_HOST_PORT" '{
  status: $s,
  endpoint: (if $ip == "" then null else {
    wss: ("ws://" + $ip + ":" + ($port|tostring) + "/ws"),
    baseUrl: ("http://" + $ip + ":" + ($port|tostring))
  } end),
  hostInfo: {
    hostId: ("lxc-" + $n),
    displayName: $n,
    capabilities: ["exec.run","files.read","files.write","files.delete","files.mkdir","files.list","serve.start","serve.list","serve.stop","serve.stopAll","peers.list","peers.invite","peers.accept","peers.reject","peers.revoke","workspaces.list","workspaces.get","workspaces.create","workspaces.delete"],
    ip: (if $ip == "" then null else $ip end)
  }
}'
