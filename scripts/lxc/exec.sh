#!/usr/bin/env bash
set -euo pipefail
in=$(cat)
name=$(jq -r '.config.name' <<<"$in")
cmd=$(jq -r '.data.cmd | if type=="array" then join(" ") else . end' <<<"$in")
set +e
out=$(lxc exec "$name" -- sh -c "$cmd" 2>&1); code=$?
set -e
jq -n --arg out "$out" --argjson code "$code" '{ stdout:$out, exitCode:$code }'
