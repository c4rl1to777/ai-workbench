#!/usr/bin/env bash
set -euo pipefail
in=$(cat)
name=$(jq -r '.config.name' <<<"$in")

# Container gone?
if ! info=$(lxc query "/1.0/instances/$name/state" 2>/dev/null); then
  echo '{"status":"destroyed"}'
  exit 0
fi

state_raw=$(jq -r '.status // "Unknown"' <<<"$info")

# First global IPv4 across all interfaces.
ipv4=$(jq -r '
  (.network // {})
  | to_entries
  | map(.value.addresses // [])
  | flatten
  | map(select(.family == "inet" and .scope == "global"))
  | .[0].address // ""
' <<<"$info")

case "$state_raw" in
  Running) state="running" ;;
  Stopped) state="stopped" ;;
  Frozen)  state="suspended" ;;
  *)       state="unknown" ;;
esac

jq -n --arg s "$state" --arg n "$name" --arg ip "$ipv4" '{
  status: $s,
  hostInfo: {
    hostId: ("lxc-" + $n),
    displayName: $n,
    capabilities: ["exec", "fs"],
    ip: (if $ip == "" then null else $ip end)
  }
}'
