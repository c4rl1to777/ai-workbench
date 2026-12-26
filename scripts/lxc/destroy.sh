#!/usr/bin/env bash
set -euo pipefail
in=$(cat); name=$(jq -r '.config.name' <<<"$in")
lxc delete --force "$name" >&2 || true
