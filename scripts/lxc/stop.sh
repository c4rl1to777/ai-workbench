#!/usr/bin/env bash
set -euo pipefail
in=$(cat); name=$(jq -r '.config.name' <<<"$in")
lxc stop "$name" || true
echo '{"status":"stopped"}'
