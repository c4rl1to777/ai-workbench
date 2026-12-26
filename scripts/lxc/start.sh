#!/usr/bin/env bash
set -euo pipefail
in=$(cat); name=$(jq -r '.config.name' <<<"$in")
lxc start "$name"
echo '{"status":"running"}'
